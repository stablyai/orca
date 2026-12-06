// Hooks of bots on agents the previous release can't read, kept out of the host ledger file. That
// release reads only the ledger file, finds no such bot and deletes its hook in the cloud, so after a
// rollback the hook's URL would be gone for good.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { isMissingFileError } from '../runtime/rpc/server/pairing/device-registry-corruption'

const NEWER_AGENT_HOOKS_FILE = 'webhook-host-newer-agents.json'

type FiledHook = { hookId: string; botId: string }

type NewerHooksLedger<H extends FiledHook> = {
  account: string
  hooks: readonly H[]
  otherAccounts?: Record<string, { hooks: readonly H[] }>
}

export class NewerAgentHooks<H extends FiledHook> {
  // The file's hooks as last read or written; text is null while the ledger file may still hold some.
  private written: { text: string | null; ids: ReadonlySet<string> } | null = null
  // The ledger file as last written, so a change to these hooks alone doesn't rewrite it.
  private ledgerText: string | null = null

  constructor(
    private readonly userDataPath: string,
    private readonly botIds: () => ReadonlySet<string>,
    private readonly hookSchema: z.ZodType<H>
  ) {}

  private get path(): string {
    return join(this.userDataPath, NEWER_AGENT_HOOKS_FILE)
  }

  /** All newer-agent hooks on disk keyed by Orca account, including preserved other accounts. */
  readByAccount(): Record<string, H[]> {
    try {
      const parsed = z
        .object({
          account: z.string(),
          hooks: z.array(this.hookSchema),
          otherAccounts: z.record(z.string(), z.array(this.hookSchema)).optional()
        })
        .safeParse(JSON.parse(readFileSync(this.path, 'utf8')))
      if (!parsed.success) {
        return {}
      }
      const byAccount: Record<string, H[]> = {}
      for (const [acct, hooks] of Object.entries(parsed.data.otherAccounts ?? {})) {
        if (hooks.length > 0) {
          byAccount[acct] = hooks
        }
      }
      if (parsed.data.hooks.length > 0) {
        byAccount[parsed.data.account] = parsed.data.hooks
      }
      return byAccount
    } catch (error) {
      if (!isMissingFileError(error)) {
        console.warn(`[webhooks] ${NEWER_AGENT_HOOKS_FILE} was unreadable; starting a new one`)
      }
      return {}
    }
  }

  /** Tracks what is currently filed in this file so `unfiled` and `save` skip redundant writes. */
  noteLoaded(ledger: NewerHooksLedger<H>, misfiledInLedger: boolean): void {
    const filed = this.snapshot(ledger)
    this.written = misfiledInLedger ? { ...filed, text: null } : filed
  }

  /** A bot changed agents since the last write, so its hooks belong in the other file. */
  unfiled(ledger: NewerHooksLedger<H>): boolean {
    return this.snapshot(ledger).text !== this.written?.text
  }

  private split(ledger: NewerHooksLedger<H>): {
    newer: H[]
    rest: H[]
    otherNewer: Record<string, H[]>
    otherRest: Record<string, { hooks: H[] } & Record<string, unknown>>
  } {
    const botIds = this.botIds()
    const newer = ledger.hooks.filter((hook) => botIds.has(hook.botId))
    const rest = ledger.hooks.filter((hook) => !botIds.has(hook.botId))
    const otherNewer: Record<string, H[]> = {}
    const otherRest: Record<string, { hooks: H[] } & Record<string, unknown>> = {}
    for (const [acct, saved] of Object.entries(ledger.otherAccounts ?? {})) {
      const acctNewer = saved.hooks.filter((hook) => botIds.has(hook.botId))
      const acctRest = saved.hooks.filter((hook) => !botIds.has(hook.botId))
      if (acctNewer.length > 0) {
        otherNewer[acct] = acctNewer
      }
      otherRest[acct] = { ...saved, hooks: acctRest }
    }
    return { newer, rest, otherNewer, otherRest }
  }

  private snapshot(ledger: NewerHooksLedger<H>): { text: string; ids: ReadonlySet<string> } {
    const { newer, otherNewer } = this.split(ledger)
    const payload = {
      account: ledger.account,
      hooks: newer,
      ...(Object.keys(otherNewer).length > 0 ? { otherAccounts: otherNewer } : {})
    }
    const allNewer = [...newer, ...Object.values(otherNewer).flat()]
    return { text: JSON.stringify(payload, null, 2), ids: new Set(allNewer.map((h) => h.hookId)) }
  }

  /**
   * Writes the ledger file without these hooks, and this file when they changed. A hook moving
   * between the two lands in its new file first, so a crash between the writes leaves it in both.
   */
  save(ledgerPath: string, ledger: NewerHooksLedger<H>, durable: boolean): void {
    const { rest, otherRest } = this.split(ledger)
    const next = this.snapshot(ledger)
    const saveLedger = () => {
      const nextLedger = {
        ...ledger,
        hooks: rest,
        ...(Object.keys(otherRest).length > 0 ? { otherAccounts: otherRest } : {})
      }
      const text = JSON.stringify(nextLedger, null, 2)
      if (text !== this.ledgerText) {
        writeSecureFile(ledgerPath, text, { durable })
        this.ledgerText = text
      }
    }
    if (next.text === this.written?.text) {
      saveLedger()
      return
    }
    const saveNewer = () => {
      writeSecureFile(this.path, next.text, { durable })
      this.written = next
    }
    const allRest = [...rest, ...Object.values(otherRest).flatMap((entry) => entry.hooks)]
    if (allRest.some((hook) => this.written?.ids.has(hook.hookId))) {
      saveLedger()
      saveNewer()
    } else {
      saveNewer()
      saveLedger()
    }
  }
}
