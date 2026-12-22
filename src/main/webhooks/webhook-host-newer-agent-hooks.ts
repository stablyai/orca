// Keep registrations with bots a downgraded host cannot see. Otherwise its orphan cleanup
// removes the hook in the cloud. The build before Blue already reads the newer-agents file.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { isMissingFileError } from '../runtime/rpc/server/pairing/device-registry-corruption'

const FILES = {
  newer: 'webhook-host-newer-agents.json',
  daybreak: 'webhook-host-daybreak.json'
}
const groups = ['newer', 'daybreak'] as const
type Group = keyof typeof FILES
type FiledHook = { hookId: string; botId: string }
export type HookFilesByBot = () => ReadonlyMap<string, Group>

export class NewerAgentHooks<H extends FiledHook> {
  private readonly written = new Map<Group, readonly H[]>()
  private ledgerText: string | null = null
  private misfiled = false

  constructor(
    private readonly userDataPath: string,
    private readonly filesByBot: HookFilesByBot,
    private readonly hookSchema: z.ZodType<H>
  ) {}

  /** Prefer the ledger on duplicates. An older host may have edited its copy since rollback. */
  load(account: string, ledgerHooks: H[]): H[] {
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
    const files = this.filesByBot()
    const write = (group: Group, hooks: H[]) => {
      if (JSON.stringify(this.written.get(group)) === JSON.stringify(hooks)) {
        return
      }
      const text = JSON.stringify({ account: ledger.account, hooks }, null, 2)
      writeSecureFile(join(this.userDataPath, FILES[group]), text, { durable })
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
      writeSecureFile(ledgerPath, text, { durable })
      this.ledgerText = text
    }
    this.misfiled = false
    for (const [group, hooks] of finish) {
      write(group, hooks)
    }
  }
}
