/**
 * Whether an agent login may go ahead without asking, may not happen at all, or needs a person.
 * Only a caller main verified can match an allow rule: a bot, by the Orca token its run was given.
 * Everything else an agent says about itself (its terminal, its session id) is asked about.
 */
import type {
  BrowserPasswordAgentAccess,
  BrowserPasswordAgentAuditCaller
} from '../../shared/browser/passwords/browser-password-agent-access'
import type { BrowserPasswordEntrySummary } from '../../shared/browser/passwords/browser-passwords-types'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type {
  BrowserPasswordAgentDecision,
  BrowserPasswordAgentUse
} from './browser-password-agent-approval'
import {
  auditApprovalOf,
  type BrowserPasswordAgentAuditTrail
} from './browser-password-agent-audit-record'
import {
  chooseBrowserPasswordAgentEntry,
  type BrowserPasswordAgentEntryChoice
} from './browser-password-agent-login-rules'

/**
 * Who a bot token names: none (the owner's own terminal or agent), a bot, or one that ended. A bot's
 * name is for the approval prompt; only its id is matched or recorded.
 */
export type BrowserPasswordAgentBot =
  | { kind: 'owner' }
  | { kind: 'bot'; botId: string; name: string }
  | { kind: 'ended' }

export const BROWSER_PASSWORD_AGENT_ACCESS_OFF_DETAIL =
  'Agent use is off for this saved login (Settings > Browser > Passwords). Nothing was filled.'

export function browserPasswordAgentAuditCaller(
  caller: RpcCallerIdentity | undefined,
  agentSessionId: string | undefined,
  bot: BrowserPasswordAgentBot
): BrowserPasswordAgentAuditCaller {
  if (bot.kind === 'bot') {
    return { kind: 'bot', id: bot.botId, verified: true }
  }
  if (bot.kind === 'ended') {
    // Deleted, or Orca restarted since the run started: the token names no bot any more.
    return { kind: 'bot', id: null, verified: false }
  }
  if (caller?.kind === 'paired-device') {
    return { kind: 'paired-device', id: caller.deviceId, verified: true }
  }
  if (agentSessionId) {
    return { kind: 'agent-session', id: agentSessionId, verified: false }
  }
  return caller?.kind === 'desktop'
    ? { kind: 'desktop', id: null, verified: true }
    : { kind: 'local-cli', id: null, verified: false }
}

export type BrowserPasswordAgentAccessVerdict = 'ask' | 'never' | 'allow'

export function decideBrowserPasswordAgentAccess(
  access: BrowserPasswordAgentAccess | undefined,
  caller: BrowserPasswordAgentAuditCaller
): BrowserPasswordAgentAccessVerdict {
  if (access?.mode === 'never') {
    return 'never'
  }
  if (access?.mode !== 'allow' || caller.kind !== 'bot' || !caller.verified || !caller.id) {
    return 'ask'
  }
  const botId = caller.id
  return access.callers.some((listed) => listed.botId === botId) ? 'allow' : 'ask'
}

export function isAgentUseOff(entry: Pick<BrowserPasswordEntrySummary, 'agentAccess'>): boolean {
  return entry.agentAccess?.mode === 'never'
}

/**
 * Picks among the logins agents may use. When none fits but a login with agent use off does, the
 * agent is told agent use is off for it rather than that no login exists.
 */
export function chooseBrowserPasswordEntryForAgent(
  origin: string,
  exact: readonly BrowserPasswordEntrySummary[],
  selector: { entryId?: string; username?: string }
): BrowserPasswordAgentEntryChoice | { kind: 'off'; entryId?: string } {
  const visible = exact.filter((entry) => !isAgentUseOff(entry))
  const choice = chooseBrowserPasswordAgentEntry(origin, visible, selector)
  if (choice.kind !== 'none') {
    return choice
  }
  const off = chooseBrowserPasswordAgentEntry(origin, exact.filter(isAgentUseOff), selector)
  if (off.kind === 'one') {
    return { kind: 'off', entryId: off.entry.id }
  }
  return off.kind === 'ambiguous' ? { kind: 'off' } : choice
}

/**
 * Null when the login's allow rule or a person approved this use; otherwise why not, for the agent.
 * Records on `trail` how it was decided.
 */
export async function approveBrowserPasswordAgentUse(
  decide: (use: BrowserPasswordAgentUse) => Promise<BrowserPasswordAgentDecision>,
  input: Pick<BrowserPasswordAgentUse, 'caller' | 'agentSessionId'> & {
    bot: BrowserPasswordAgentBot
  },
  caller: BrowserPasswordAgentAuditCaller,
  entry: BrowserPasswordEntrySummary,
  trail: Pick<BrowserPasswordAgentAuditTrail, 'approval'>
): Promise<string | null> {
  const access = decideBrowserPasswordAgentAccess(entry.agentAccess, caller)
  if (access !== 'ask') {
    trail.approval = access === 'allow' ? 'allow-rule' : 'denied'
    return access === 'allow' ? null : BROWSER_PASSWORD_AGENT_ACCESS_OFF_DETAIL
  }
  // Recorded once the prompt settles: 'denied' only when a person declined, 'none' when Orca could
  // not ask. A prompt that throws leaves the trail at 'none' too.
  const decision = await decide({
    caller: input.caller,
    agentSessionId: input.agentSessionId,
    // Only a bot main verified by its token is named; the prompt never repeats what a caller claims.
    botName: input.bot.kind === 'bot' ? input.bot.name : undefined,
    origin: entry.origin,
    username: entry.username,
    entryId: entry.id
  })
  trail.approval = auditApprovalOf(decision)
  if (decision.allowed) {
    return null
  }
  // 'unavailable' covers Touch ID that cannot prompt and a dialog that failed to open alike.
  return decision.reason === 'declined'
    ? 'The user declined. Nothing was filled.'
    : 'Orca could not ask the user right now. Nothing was filled.'
}
