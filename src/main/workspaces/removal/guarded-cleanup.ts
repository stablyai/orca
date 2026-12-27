import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeFileDurable } from '../../filesystem/durable-file-write'

import { cleanupTarget, cleanupGate, type CleanupGate, type CleanupTarget } from './cleanup-gate'
const recordSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      instance: z.string().min(1),
      clients: z.array(
        z
          .object({
            owner: z.string().regex(/^[a-f0-9]{64}$/),
            sequence: z.number().int().positive(),
            grant: z.string().uuid(),
            held: z.boolean()
          })
          .strict()
      )
    })
    .strict()
)

type RecordState = z.infer<typeof recordSchema>

function digest(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function ownerKey(device: string, proof: string): string {
  if (!device || !/^[a-f0-9]{64}$/.test(proof)) {
    throw new Error('invalid_grant')
  }
  return digest(device, proof)
}

export class DraftHolds {
  private tail = Promise.resolve()
  private readonly uncertain = new Set<string>()

  constructor(
    private readonly directory: string,
    private readonly gate: CleanupGate
  ) {}

  private path(target: CleanupTarget): string {
    return join(this.directory, `draft-holds-${digest(target.host, target.id)}.json`)
  }

  private async read(path: string): Promise<RecordState | undefined> {
    try {
      const state = recordSchema.parse(JSON.parse(await readFile(path, 'utf8')))
      if (new Set(state.clients.map((c) => c.owner)).size !== state.clients.length) {
        throw new Error('invalid_grant')
      }
      return state
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined
      }
      throw new Error('ownership_unverifiable')
    }
  }

  private exposed?: Set<string>
  private async exposedKeys(): Promise<Set<string>> {
    if (!this.exposed) {
      try {
        const saved = await readFile(join(this.directory, 'guarded-cleanup-legacy-desktop'), 'utf8')
        this.exposed ??= new Set(
          z.array(z.string().regex(/^[a-f0-9]{64}$/)).parse(JSON.parse(saved))
        )
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw new Error('ownership_unverifiable')
        }
        this.exposed ??= new Set()
      }
    }
    return this.exposed
  }
  // Claim the entire batch before any await. The subscriber only publishes after durability.
  async noteLegacyDesktop(ids: readonly string[]): Promise<void> {
    const keys = new Set(ids)
    const release: (() => void)[] = []
    try {
      for (const id of keys) {
        if (!this.exposed?.has(digest('local', id))) {
          release.push(this.gate.admit(cleanupTarget(id)))
        }
      }
      if (!release.length) {
        return
      }
      const job = this.tail.then(async () => {
        const exposed = await this.exposedKeys()
        const next = new Set(exposed)
        for (const id of keys) {
          next.add(digest('local', id))
        }
        if (next.size === exposed.size) {
          return
        }
        const file = join(this.directory, 'guarded-cleanup-legacy-desktop')
        await writeFileDurable(`${file}.${randomUUID()}`, file, JSON.stringify([...next]), 0o600)
        this.exposed = next
      })
      this.tail = job.then(
        () => undefined,
        () => undefined
      )
      await job
    } finally {
      for (const leave of release) {
        leave()
      }
    }
  }
  async inspect(target: CleanupTarget): Promise<'unknown' | 'held' | 'clear'> {
    const path = this.path(target)
    await this.tail
    const state = await this.read(path)
    if (
      (await this.exposedKeys()).has(digest(target.host, target.id)) ||
      this.uncertain.has(path) ||
      !state ||
      state.instance !== target.instance
    ) {
      return 'unknown'
    }
    return state.clients.some((client) => client.held) ? 'held' : 'clear'
  }

  private async update<T>(
    target: CleanupTarget,
    create: boolean,
    edit: (state: RecordState) => T
  ): Promise<T> {
    const done = this.gate.admit(target)
    const path = this.path(target)
    const job = this.tail.then(async () => {
      const saved = await this.read(path)
      if (
        this.uncertain.has(path) ||
        !target.instance ||
        (create ? saved !== undefined : saved?.instance !== target.instance)
      ) {
        throw new Error('ownership_unverifiable')
      }
      const state = saved ?? { version: 1, instance: target.instance, clients: [] }
      const result = edit(state)
      try {
        await writeFileDurable(`${path}.${randomUUID()}`, path, JSON.stringify(state), 0o600)
      } catch (error) {
        this.uncertain.add(path)
        throw error
      }
      return result
    })
    // The caller receives the failure; unrelated workspaces can still publish.
    this.tail = job.then(
      () => undefined,
      () => undefined
    )
    return job.finally(done)
  }

  coverNew(target: CleanupTarget): Promise<void> {
    return this.update(target, true, () => undefined)
  }

  acquire(target: CleanupTarget, device: string, proof: string, sequence: number): Promise<string> {
    const owner = ownerKey(device, proof)
    return this.update(target, false, (state) => {
      const previous = state.clients.find((client) => client.owner === owner)
      if (previous?.sequence === sequence && previous.held) {
        return previous.grant
      }
      if (
        !Number.isSafeInteger(sequence) ||
        sequence !== (previous?.sequence ?? 0) + 1 ||
        previous?.held
      ) {
        throw new Error('invalid_grant')
      }
      const client = { owner, sequence, grant: randomUUID(), held: true }
      if (previous) {
        Object.assign(previous, client)
      } else {
        state.clients.push(client)
      }
      return client.grant
    })
  }

  release(target: CleanupTarget, device: string, proof: string, grant: string): Promise<void> {
    const owner = ownerKey(device, proof)
    return this.update(target, false, (state) => {
      const client = state.clients.find((candidate) => candidate.owner === owner)
      if (!client || client.grant !== grant) {
        throw new Error('invalid_grant')
      }
      client.held = false
    })
  }
}

const stores = new Map<string, DraftHolds>()
export function profileDraftHolds(directory: string): DraftHolds {
  let store = stores.get(directory)
  if (!store) {
    store = new DraftHolds(directory, cleanupGate)
    stores.set(directory, store)
  }
  return store
}

export async function registerDraftCoverage(
  directory: string,
  target: CleanupTarget
): Promise<void> {
  if (!directory || !target.instance || target.host !== 'local') {
    return
  }
  try {
    await profileDraftHolds(directory).coverNew(target)
  } catch (error) {
    console.warn(
      '[guarded cleanup] Could not establish draft coverage; protected cleanup will retain this workspace.',
      error instanceof Error ? error.name : 'unknown'
    )
  }
}
