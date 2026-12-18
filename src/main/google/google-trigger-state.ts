// Where each Google account's checks left off (Gmail history point, each calendar's sync token), and
// since when each bot has listened on an account. No secrets. It sits beside this runtime's own data,
// not with the shared sign-ins: another Orca on this machine (orca serve, a dev build) has its own
// rules and must not prune these.
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'
import { googleTriggerStatePath } from './google-trigger-state-path'
import type { GoogleRuleTarget } from './google-trigger-match'

const StateSchema = lazyZodSchema(() =>
  z.object({
    accounts: z
      .record(
        z.string(),
        z.object({
          historyId: z.string().optional(),
          calendars: z.record(z.string(), z.object({ syncToken: z.string().optional() })).optional()
        })
      )
      .default({}),
    /** `${botId} ${account}` to when that bot began listening there: older mail never starts it. */
    listeners: z.record(z.string(), z.number()).default({})
  })
)

export type GoogleTriggerState = z.infer<typeof StateSchema>

export const listenerKey = (botId: string, account: string) => `${botId} ${account}`

/** Only a live check can start listening or establish a new Gmail cursor. */
export function pruneGoogleTriggerState(
  state: GoogleTriggerState,
  targets: readonly Pick<GoogleRuleTarget, 'botId' | 'account' | 'rule'>[]
): boolean {
  const listeners = new Set<string>()
  const hasGmail = new Map<string, boolean>()
  for (const { botId, account, rule } of targets) {
    listeners.add(listenerKey(botId, account))
    hasGmail.set(account, rule.source === 'gmail' || hasGmail.get(account) === true)
  }
  let changed = false
  for (const key of Object.keys(state.listeners)) {
    if (!listeners.has(key)) {
      delete state.listeners[key]
      changed = true
    }
  }
  for (const [account, saved] of Object.entries(state.accounts)) {
    if (!hasGmail.has(account)) {
      delete state.accounts[account]
      changed = true
    } else if (!hasGmail.get(account) && 'historyId' in saved) {
      delete saved.historyId
      changed = true
    }
  }
  return changed
}

export function readGoogleTriggerState(path = googleTriggerStatePath()): GoogleTriggerState {
  try {
    const parsed = StateSchema.safeParse(JSON.parse(readFileSync(path, 'utf-8')))
    if (parsed.success) {
      return parsed.data
    }
  } catch {
    // Nothing saved yet, or unreadable: start from now.
  }
  return { accounts: {}, listeners: {} }
}

export function writeGoogleTriggerState(
  state: GoogleTriggerState,
  path = googleTriggerStatePath()
): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileAtomically(path, `${JSON.stringify(state)}\n`)
}
