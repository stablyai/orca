// Keep registrations with bots a downgraded host cannot see. Otherwise its orphan cleanup
// removes the hook in the cloud. The build before Blue already reads the newer-agents file.
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { writeSecureFileAsync } from '../../shared/secure-storage/secure-file-async-write'
import { StoredLedger } from './webhook-host-ledger-schemas'
import { isMissingFileError } from '../runtime/rpc/server/pairing/device-registry-corruption'

const FILES = {
  newer: 'webhook-host-newer-agents.json',
  daybreak: 'webhook-host-daybreak.json'
}
const groups = ['newer', 'daybreak'] as const
type Group = keyof typeof FILES
export type HookPartition = Group | 'legacy'
type FiledHook = { hookId: string; botId: string }
export type HookFilesByBot = () => ReadonlyMap<string, Group>

export const WEBHOOK_LEDGER_FILE = 'webhook-host.json'

async function readHookFile(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error
    }
    return undefined
  }
}

// Keep the full records, including calls, pending changes and fields from newer builds.
const hookFile = lazyZodSchema(() =>
  z.looseObject({
    account: z.string().min(1),
    hooks: z.array(z.looseObject({ botId: z.string(), hookId: z.string() }))
  })
)

export class NewerAgentHooks<H extends FiledHook> {
  private readonly written = new Map<Group, readonly H[]>()
  private ledgerText: string | null = null
  private misfiled = false
  private revision = 0

  constructor(
    private readonly userDataPath: string,
    private readonly filesByBot: HookFilesByBot,
    private readonly hookSchema: z.ZodType<H>
  ) {}

  /**
   * The previous host must never see a registration before its bot. Move to the
   * protected file before opt-in and back after opt-out. Use the same on-disk
   * ownership checks even when the owner has signed out of the running host.
   */
  async moveBotHooks(
    botId: string,
    account: () => string | null,
    destination: HookPartition,
    checkOnly: boolean
  ): Promise<void> {
    const owner = account()
    const revision = ++this.revision
    const shouldPublish = () => this.revision === revision && account() === owner
    const check = () => {
      if (!shouldPublish()) {
        throw new Error('Webhook registrations changed while saving. Please try again.')
      }
    }
    const file = (partition: HookPartition) =>
      join(this.userDataPath, partition === 'legacy' ? WEBHOOK_LEDGER_FILE : FILES[partition])
    const publish = async (partition: HookPartition, value: unknown, hooks: H[]) => {
      check()
      await writeSecureFileAsync(file(partition), JSON.stringify(value, null, 2), {
        durable: true,
        shouldPublish,
        onPublished: () => {
          if (partition === 'legacy') {
            this.ledgerText = null
          } else if (this.written.has(partition)) {
            // A move can repair the file, but the live ledger still needs its other hooks.
            this.written.set(partition, hooks)
          }
        }
      })
      check()
    }
    const sources: HookPartition[] = destination === 'daybreak' ? ['newer', 'legacy'] : ['daybreak']
    for (const partition of sources) {
      const raw = await readHookFile(file(partition))
      check()
      if (raw === undefined) {
        continue
      }
      const source = hookFile.parse(raw)
      const moving = source.hooks.filter((hook) => hook.botId === botId)
      if (!moving.length) {
        continue
      }
      if (owner !== null && source.account !== owner) {
        throw new Error('Cannot move webhook registrations owned by another account.')
      }
      const prior = await readHookFile(file(destination))
      check()
      const target =
        prior === undefined
          ? {
              account: source.account,
              hooks: [],
              ...(destination === 'legacy' ? { calls: [], intents: [] } : {})
            }
          : hookFile.parse(prior)
      if (
        target.account !== source.account &&
        (destination === 'legacy' || target.hooks.length > 0)
      ) {
        throw new Error('Cannot move webhook registrations between accounts.')
      }
      const hooks = new Map(target.hooks.map((hook) => [hook.hookId, hook]))
      for (const hook of moving) {
        const existing = hooks.get(hook.hookId)
        if (existing && existing.botId !== botId) {
          throw new Error('Webhook registration belongs to another bot.')
        }
        // After an interrupted move the older host may have edited its copy.
        if (destination === 'daybreak' || !existing) {
          hooks.set(hook.hookId, hook)
        }
      }
      const next = { ...target, account: source.account, hooks: [...hooks.values()] }
      source.hooks = source.hooks.filter((hook) => hook.botId !== botId)
      const arriving = this.hookSchema.array().parse(next.hooks)
      const remaining = this.hookSchema.array().parse(source.hooks)
      if (destination === 'legacy') {
        StoredLedger.parse(next)
      }
      if (!checkOnly) {
        await publish(destination, next, arriving)
        await publish(partition, source, remaining)
      }
    }
  }

  /** Prefer the ledger on duplicates. An older host may have edited its copy since rollback. */
  load(account: string, ledgerHooks: H[]): H[] {
    this.revision++
    const files = this.filesByBot()
    this.ledgerText = null
    this.misfiled = ledgerHooks.some((hook) => files.has(hook.botId))
    const hooks = new Map(ledgerHooks.map((hook) => [hook.hookId, hook]))
    for (const group of groups) {
      const stored = this.read(group, account)
      if (!stored) {
        this.written.delete(group)
        continue
      }
      this.written.set(group, structuredClone(stored))
      for (const hook of stored) {
        if (!hooks.has(hook.hookId)) {
          hooks.set(hook.hookId, hook)
        }
      }
    }
    return [...hooks.values()]
  }

  private read(group: Group, account: string): H[] | undefined {
    const file = FILES[group]
    try {
      const parsed = z
        .object({ account: z.string(), hooks: z.array(this.hookSchema) })
        .safeParse(JSON.parse(readFileSync(join(this.userDataPath, file), 'utf8')))
      if (parsed.success) {
        if (parsed.data.account === account) {
          return parsed.data.hooks
        }
        return group === 'daybreak' && parsed.data.hooks.length ? undefined : []
      }
    } catch (error) {
      if (isMissingFileError(error)) {
        return []
      }
    }
    if (group === 'daybreak') {
      return undefined
    }
    console.warn(`[webhooks] ${file} was unreadable; starting a new one`)
    return []
  }

  /** Reconcile a previously unreadable partition before allowing writes to its only copy. */
  recoverDaybreak(account: string, hooks: H[]): void {
    if (this.written.has('daybreak')) {
      return
    }
    const recovered = this.read('daybreak', account)
    if (recovered) {
      const known = new Set(hooks.map((hook) => hook.hookId))
      hooks.push(...recovered.filter((hook) => !known.has(hook.hookId)))
      this.written.set('daybreak', structuredClone(recovered))
    }
  }

  unfiled(hooks: readonly H[]): boolean {
    const files = this.filesByBot()
    return (
      this.misfiled ||
      groups.some(
        (group) =>
          JSON.stringify(hooks.filter((hook) => files.get(hook.botId) === group)) !==
          JSON.stringify(this.written.get(group) ?? [])
      )
    )
  }

  save(
    ledgerPath: string,
    ledger: { account: string; hooks: readonly H[] },
    durable: boolean
  ): void {
    this.revision++
    const files = this.filesByBot()
    if (
      !this.written.has('daybreak') &&
      ledger.hooks.some((hook) => files.get(hook.botId) === 'daybreak')
    ) {
      throw new Error('Cannot save webhook registrations until the Daybreak file is readable.')
    }
    const persist = (file: string, text: string) => writeSecureFile(file, text, { durable })
    const write = (group: Group, hooks: H[]) => {
      if (
        !this.written.has(group) ||
        JSON.stringify(this.written.get(group)) === JSON.stringify(hooks)
      ) {
        return
      }
      const text = JSON.stringify({ account: ledger.account, hooks }, null, 2)
      persist(join(this.userDataPath, FILES[group]), text)
      this.written.set(group, structuredClone(hooks))
    }
    // A move must land in the destination before it leaves its source, including simultaneous
    // moves in opposite directions. A crash between writes leaves a duplicate, never a lost hook.
    const retained = new Set(ledger.hooks.map((hook) => hook.hookId))
    const finish = new Map<Group, H[]>()
    for (const group of groups) {
      const next = ledger.hooks.filter((hook) => files.get(hook.botId) === group)
      const staying = new Set(next.map((hook) => hook.hookId))
      const leaving = (this.written.get(group) ?? []).filter(
        (hook) => retained.has(hook.hookId) && !staying.has(hook.hookId)
      )
      if (leaving.length) {
        finish.set(group, next)
      }
      write(group, [...next, ...leaving])
    }
    const hooks = ledger.hooks.filter((hook) => !files.has(hook.botId))
    const text = JSON.stringify({ ...ledger, hooks }, null, 2)
    if (text !== this.ledgerText) {
      persist(ledgerPath, text)
      this.ledgerText = text
    }
    this.misfiled = false
    for (const [group, hooks] of finish) {
      write(group, hooks)
    }
  }
}
