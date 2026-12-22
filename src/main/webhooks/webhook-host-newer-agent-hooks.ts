// Keep registrations with bots a downgraded host cannot see. Otherwise its orphan cleanup
// removes the hook in the cloud. The build before Blue already reads the newer-agents file.
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { writeSecureFileAsync } from '../../shared/secure-storage/secure-file-async-write'
import { isMissingFileError } from '../runtime/rpc/server/pairing/device-registry-corruption'

const FILES = {
  newer: 'webhook-host-newer-agents.json',
  daybreak: 'webhook-host-daybreak.json'
}
const groups = ['newer', 'daybreak'] as const
type Group = keyof typeof FILES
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
   * An existing bot must remain readable until the old host cannot find its registration.
   * Check disk even while signed out. A live ledger write supersedes this snapshot.
   */
  async protectDaybreak(botId: string, account: string | null): Promise<void> {
    const revision = ++this.revision
    const shouldPublish = () => this.revision === revision
    const check = () => {
      if (!shouldPublish()) {
        throw new Error('Webhook registrations changed while saving. Please try again.')
      }
    }
    const publish = async (file: string, value: unknown, onPublished: () => void) => {
      check()
      await writeSecureFileAsync(file, JSON.stringify(value, null, 2), {
        durable: true,
        shouldPublish,
        onPublished
      })
      check()
    }
    for (const name of [FILES.newer, WEBHOOK_LEDGER_FILE]) {
      const file = join(this.userDataPath, name)
      const raw = await readHookFile(file)
      check()
      if (raw === undefined) {
        continue
      }
      const source = hookFile.parse(raw)
      const moving = source.hooks.filter((hook) => hook.botId === botId)
      if (!moving.length) {
        continue
      }
      if (account !== null && source.account !== account) {
        throw new Error('Cannot move webhook registrations owned by another account.')
      }
      const targetFile = join(this.userDataPath, FILES.daybreak)
      const prior = await readHookFile(targetFile)
      const target =
        prior === undefined ? { account: source.account, hooks: [] } : hookFile.parse(prior)
      if (target.account !== source.account && target.hooks.length > 0) {
        throw new Error('Cannot move webhook registrations between accounts.')
      }
      const hooks = new Map(target.hooks.map((hook) => [hook.hookId, hook]))
      for (const hook of moving) {
        hooks.set(hook.hookId, hook)
      }
      const next = { ...target, account: source.account, hooks: [...hooks.values()] }
      source.hooks = source.hooks.filter((hook) => hook.botId !== botId)
      const protectedHooks = this.hookSchema.array().parse(next.hooks)
      const remaining = this.hookSchema.array().parse(source.hooks)
      await publish(targetFile, next, () => this.written.set('daybreak', protectedHooks))
      await publish(file, source, () => {
        if (name === FILES.newer) {
          this.written.set('newer', remaining)
        } else {
          this.ledgerText = null
        }
      })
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
      this.written.set(group, structuredClone(stored))
      for (const hook of stored) {
        if (!hooks.has(hook.hookId)) {
          hooks.set(hook.hookId, hook)
        }
      }
    }
    return [...hooks.values()]
  }

  private read(group: Group, account: string): H[] {
    const file = FILES[group]
    try {
      const parsed = z
        .object({ account: z.string(), hooks: z.array(this.hookSchema) })
        .safeParse(JSON.parse(readFileSync(join(this.userDataPath, file), 'utf8')))
      return parsed.success && parsed.data.account === account ? parsed.data.hooks : []
    } catch (error) {
      if (!isMissingFileError(error)) {
        console.warn(`[webhooks] ${file} was unreadable; starting a new one`)
      }
      return []
    }
  }

  unfiled(hooks: readonly H[]): boolean {
    const files = this.filesByBot()
    return (
      this.misfiled ||
      groups.some(
        (group) =>
          JSON.stringify(hooks.filter((hook) => files.get(hook.botId) === group)) !==
          JSON.stringify(this.written.get(group))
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
    const persist = (file: string, text: string) => writeSecureFile(file, text, { durable })
    const write = (group: Group, hooks: H[]) => {
      if (JSON.stringify(this.written.get(group)) === JSON.stringify(hooks)) {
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
