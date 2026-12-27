import type { NativeChatClaudePin } from '../claude-account/use-native-chat-claude-account'
import {
  getManagedAccountDisplayName,
  getOptionalEmailAccountInlineLabel
} from '../../../../../shared/agent-accounts/managed-account-display-names'
import type {
  AgentSessionAccountKind,
  AgentSessionUnavailable
} from '../../../../../shared/agent-session/failures/agent-session-availability'
import type {
  AntigravityAccountUsage,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionLatestFailureLine } from '../../../../../shared/agent-session/failures/agent-session-visible-failures'

/** No sign-in here serves this chat's pin: its account was removed, isn't known, or is on another
 *  computer, whose sign-in terminal would use that computer's selected account. */
export function claudePinWithholdsSignIn(input: {
  account: AgentSessionAccountKind | undefined
  claudePin?: NativeChatClaudePin
}): boolean {
  // Only an unpinned chat runs on System default, so that failure settles a pin the host can't tell,
  // but not one it is still asked for: the failure may be from before the pin.
  return input.claudePin === 'unknown' ? input.account !== 'system' : input.claudePin !== undefined
}

/** Signing in the account a failed turn ran on helps a pinned chat only when it is the pinned one. */
export function failedTurnWithholdsSignIn(input: {
  account: AgentSessionAccountKind | undefined
  /** The saved account the turn ran on; null on System default. */
  accountId: string | null
  claudePin?: NativeChatClaudePin
}): boolean {
  return typeof input.claudePin === 'object'
    ? !input.claudePin.saved || input.accountId !== input.claudePin.accountId
    : claudePinWithholdsSignIn(input)
}

type Submission = Pick<AgentJournalSubmission, 'dispatchState' | 'rejection' | 'submittedSequence'>

/** The chat's current failure: the newer of its latest unresolved failure line and its latest
 *  send, when that send was refused. A send that went through after the line, or a successful turn
 *  after either, leaves none. */
function currentFailure(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly Submission[]
): AgentSessionFailureFact | undefined {
  const latest = submissions.at(-1)
  // Older hosts don't say where a send sits; it is then taken as the newest thing that happened.
  const sentAt = latest ? (latest.submittedSequence ?? Number.POSITIVE_INFINITY) : null
  const lastItemSequence = items.at(-1)?.sequence ?? Number.NEGATIVE_INFINITY
  if (latest && sentAt !== null && sentAt > lastItemSequence) {
    return latest.dispatchState === 'rejected'
      ? readAgentSessionFailureFact(latest.rejection)
      : undefined
  }
  const { line, resolvedAt } = agentSessionLatestFailureLine(items)
  if (
    latest &&
    sentAt !== null &&
    sentAt > resolvedAt &&
    sentAt > (line?.sequence ?? Number.NEGATIVE_INFINITY)
  ) {
    return latest.dispatchState === 'rejected'
      ? readAgentSessionFailureFact(latest.rejection)
      : undefined
  }
  return line?.fact
}

/** Which account a chat's sign-in is for: the host's verdict or the failed launch, else the chat's
 *  current failure, else the bot kickoff's refusal. A failure that no longer stands names none. */
export function nativeChatSignInAccount(input: {
  unavailable: AgentSessionUnavailable | null | undefined
  launchDetails: unknown
  items: readonly AgentJournalRenderItem[]
  submissions: readonly Submission[] | undefined
  kickoff?: { account?: AgentSessionAccountKind } | null
}): AgentSessionAccountKind | undefined {
  if (input.unavailable?.reason === 'notSignedIn' && input.unavailable.account !== undefined) {
    return input.unavailable.account
  }
  const details = input.launchDetails
  const launchAccount =
    typeof details === 'object' && details !== null && 'account' in details
      ? accountKind(details.account)
      : undefined
  if (launchAccount !== undefined) {
    return launchAccount
  }
  const current = currentFailure(input.items, input.submissions ?? [])
  return (current?.kind === 'notSignedIn' ? current.account : undefined) ?? input.kickoff?.account
}

function accountKind(value: unknown): AgentSessionAccountKind | undefined {
  return value === 'managed' || value === 'system' ? value : undefined
}

const AGY_SIGNED_OUT: AgentSessionUnavailable = { reason: 'notSignedIn', account: 'system' }

/** Before a chat on agy's own login sends anything, the host's known answer that agy is signed out
 *  says so, as a send refused for it would; once a message was sent, its own outcome says. */
export function nativeChatAgySignedOutBeforeSend(
  agySignedOut: boolean | undefined,
  submissions: readonly unknown[] | undefined
): AgentSessionUnavailable | null {
  return agySignedOut === true && (submissions?.length ?? 0) === 0 ? AGY_SIGNED_OUT : null
}

/** Local managed account id that sign-in targets for Claude/Codex, or null. */
export function activeManagedSignInAccountId(
  settings: GlobalSettings | null | undefined,
  input: {
    agent: string
    account: AgentSessionAccountKind | undefined
    target: RuntimeClientTarget
    claudePin?: NativeChatClaudePin
  }
): string | null {
  if (!settings || input.target.kind !== 'local') {
    return null
  }
  // A pinned chat runs only on its own sign-in, so one that failed on System default needs that too.
  if (input.agent === 'claude' && input.claudePin) {
    return typeof input.claudePin === 'string' || !input.claudePin.saved
      ? null
      : launchedManagedSignInAccountId(settings, 'claude', input.claudePin.accountId)
  }
  if (input.agent === 'claude' && input.account !== 'system') {
    return (
      settings.activeClaudeManagedAccountIdsByRuntime?.host ??
      settings.activeClaudeManagedAccountId ??
      null
    )
  }
  return input.agent === 'codex' && input.account === 'managed'
    ? (settings.activeCodexManagedAccountIdsByRuntime?.host ??
        settings.activeCodexManagedAccountId ??
        null)
    : null
}

/** The saved account a failed turn ran on, while it is still one of this computer's accounts. */
export function launchedManagedSignInAccountId(
  settings: GlobalSettings | null | undefined,
  agent: 'claude' | 'codex',
  launchedAccountId: string | null
): string | null {
  const accounts =
    agent === 'codex' ? settings?.codexManagedAccounts : settings?.claudeManagedAccounts
  return accounts?.some((account) => account.id === launchedAccountId) ? launchedAccountId : null
}

/** Display label for the local saved account that sign-in targets (Claude/Codex/Antigravity). */
export function activeSignInAccountLabel(
  state: {
    settings: GlobalSettings | null | undefined
    rateLimits: {
      antigravityTarget?: RateLimitRuntimeTarget
      antigravityAccounts?: readonly AntigravityAccountUsage[]
    }
  },
  input: { agent: string; target: RuntimeClientTarget },
  accountId: string | null
): string | undefined {
  if (input.target.kind !== 'local') {
    return undefined
  }
  if (input.agent === 'antigravity') {
    if (state.rateLimits.antigravityTarget?.runtime === 'wsl') {
      return undefined
    }
    const accounts = state.rateLimits.antigravityAccounts ?? []
    const active = accounts.find((a) => a.selected) ?? accounts.find((a) => a.active)
    return active ? getOptionalEmailAccountInlineLabel(active, '') || undefined : undefined
  }
  const { settings } = state
  if (!settings || !accountId) {
    return undefined
  }
  const provider = input.agent === 'codex' ? 'codex' : 'claude'
  const accounts =
    provider === 'codex' ? settings.codexManagedAccounts : settings.claudeManagedAccounts
  return (
    getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, accountId) ??
    accounts.find((a) => a.id === accountId)?.email
  )
}
