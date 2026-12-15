import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { runTrackedTerminalAccountSwitch } from '../../../telemetry/automatic-account-switch-telemetry'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'
import {
  buildTerminalSwitchCut,
  isTerminalAccountSpent,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'

export type PendingTerminalOnward = {
  provider: AutomaticSwitchProvider
  originalCut: AutomaticAccountSwitchCut['cut']
  cutId: string
  ptyId: string
  incarnationId: string | null | undefined
  accountId: string
  sourceAccountId: string | null
}

export type ActiveTerminalOnward = PendingTerminalOnward & { signedOutAt: number }

export function takeTerminalOnward(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  row: Pick<AgentStatusIpcPayload, 'mainAgent' | 'stateStartedAt' | 'turnEndDisposition'> | null,
  adapter: { provider: AutomaticSwitchProvider; terminal?: unknown } | undefined
): ActiveTerminalOnward | null {
  const pending = map.get(paneKey)
  if (!pending) {
    return null
  }
  map.delete(paneKey)
  const err = row?.mainAgent?.outcome === 'failure' ? row.mainAgent.failure?.error : undefined
  const ok =
    adapter?.terminal &&
    row?.turnEndDisposition !== 'ambiguous' &&
    pending.provider === adapter.provider &&
    ((adapter.provider === 'claude' && err === 'authentication_failed') ||
      (adapter.provider === 'codex' && err === 'unauthorized') ||
      (adapter.provider === 'antigravity' &&
        (err === 'authentication_failed' || err === 'unauthorized' || err === 'unauthenticated')))
  return ok
    ? { ...pending, signedOutAt: row!.mainAgent!.stateStartedAt ?? row!.stateStartedAt }
    : null
}

export function rememberTerminalOnward<
  P extends { pty: { ptyId: string; incarnationId?: string | null } }
>(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  provider: AutomaticSwitchProvider,
  terminal: {
    paneForKey?: (paneKey: string) => P | null | undefined
    paneAccount: (pane: P) => string | null | undefined
  },
  previousPty: { ptyId: string; incarnationId?: string | null },
  sourceAccountId: string | null,
  originalCut: AutomaticAccountSwitchCut['cut']
): void {
  const replaced = terminal.paneForKey?.(paneKey)
  const isNewIncarnation =
    replaced &&
    (replaced.pty.ptyId !== previousPty.ptyId ||
      replaced.pty.incarnationId !== previousPty.incarnationId)
  const acct = isNewIncarnation ? terminal.paneAccount(replaced) : undefined
  if (typeof acct !== 'string' || acct === sourceAccountId) {
    return
  }
  map.delete(paneKey)
  if (map.size >= 64) {
    map.delete(map.keys().next().value!)
  }
  map.set(paneKey, {
    provider,
    originalCut,
    cutId: automaticSwitchCutIdentity(`terminal:${paneKey}`, originalCut),
    ptyId: replaced!.pty.ptyId,
    incarnationId: replaced!.pty.incarnationId,
    accountId: acct,
    sourceAccountId
  })
}

export function maybeRememberTerminalOnward(
  map: Map<string, PendingTerminalOnward>,
  paneKey: string,
  provider: AutomaticSwitchProvider,
  terminal: NonNullable<AutomaticSwitchAdapter['terminal']>,
  previousPty: { ptyId: string; incarnationId?: string | null },
  sourceAccountId: string | null,
  originalCut: AutomaticAccountSwitchCut['cut'] | undefined,
  outcome: TerminalLimitSwitchOutcome,
  latestStamp: number | undefined,
  startStamp: number
): void {
  if (
    outcome.outcome !== 'moved' ||
    !outcome.continued ||
    !originalCut ||
    (latestStamp !== undefined && latestStamp !== startStamp)
  ) {
    return
  }
  rememberTerminalOnward(
    map,
    paneKey,
    provider,
    terminal,
    previousPty,
    sourceAccountId,
    originalCut
  )
}

export function isTerminalPaneCurrent(
  deps: Pick<TerminalUsageLimitDeps, 'isSwitchingEnabled' | 'phaseOf' | 'readHookRow'>,
  terminal: NonNullable<AutomaticSwitchAdapter['terminal']>,
  pane: AutomaticSwitchTerminalPane,
  startStamp: number
): boolean {
  const { paneKey } = pane
  const cur = terminal.paneForKey?.(paneKey)
  return (
    deps.isSwitchingEnabled() &&
    isAgentPaneIdlePhase(deps.phaseOf(paneKey)) &&
    deps.readHookRow(paneKey)?.stateStartedAt === startStamp &&
    (!terminal.paneForKey ||
      (cur?.pty.ptyId === pane.pty.ptyId &&
        cur.pty.incarnationId === pane.pty.incarnationId &&
        cur.session?.id === pane.session?.id))
  )
}

export function withTerminalOnwardCut(
  base: AutomaticAccountSwitchCut,
  originalCut: AutomaticAccountSwitchCut['cut'],
  onward: ActiveTerminalOnward | undefined,
  onwardAccountId: string | undefined
): AutomaticAccountSwitchCut {
  return onward && onwardAccountId
    ? {
        ...base,
        cut: originalCut,
        launchedAccountId: onwardAccountId,
        onward: { accountId: onwardAccountId, signedOutAt: onward.signedOutAt }
      }
    : base
}

export function resolveTerminalOnwardAccount(
  onward: ActiveTerminalOnward | undefined,
  adapter: Pick<AutomaticSwitchAdapter, 'onwardAccount'>,
  pane: AutomaticSwitchTerminalPane,
  paneAccount: string | null | undefined
): string | undefined {
  if (
    !onward ||
    pane.pty.ptyId !== onward.ptyId ||
    pane.pty.incarnationId !== onward.incarnationId ||
    paneAccount !== onward.accountId ||
    onward.accountId === onward.sourceAccountId
  ) {
    return undefined
  }
  return adapter.onwardAccount?.(onward.cutId, undefined, onward.accountId)
}

export async function moveTerminalPaneIfSpent(args: {
  paneKey: string
  adapter: AutomaticSwitchAdapter
  pane: AutomaticSwitchTerminalPane
  account: string | null
  mover: AutomaticPaneMover
  deps: Pick<TerminalUsageLimitDeps, 'readCooldowns' | 'now'>
  limitMove: ReturnType<AutomaticPaneMover['noteLimitedPane']> | undefined
  continueAfterLimit: boolean
  freshLimit?: boolean
  group?: string
}): Promise<TerminalLimitSwitchOutcome> {
  const { paneKey, adapter, pane, account, mover, deps, limitMove, continueAfterLimit } = args
  const terminal = adapter.terminal!
  const current = terminal.paneForKey?.(paneKey)
  const alreadyMoved = Boolean(
    current &&
    current.pty.ptyId !== pane.pty.ptyId &&
    terminal.paneAccount(current) === terminal.hostAccount()
  )
  const target = terminal.hostAccount()
  const cooldowns = deps.readCooldowns(adapter.provider)
  const now = deps.now()
  const spent =
    target !== account &&
    (args.freshLimit || isTerminalAccountSpent(adapter, account, cooldowns, now)) &&
    ((!continueAfterLimit && adapter.provider !== 'claude') ||
      !isTerminalAccountSpent(adapter, target, cooldowns, now, args.group))
  if (!limitMove?.followupAccepted && !alreadyMoved) {
    if (!spent) {
      return { outcome: 'unmoved' }
    }
    const move = mover.movePane(adapter.provider, terminal, pane, { continueAfterLimit })
    const result = await withTimeoutResult(move, TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
    if (!result.ok || !result.value) {
      return { outcome: 'unmoved' }
    }
  }
  const ptyId = continueAfterLimit ? terminal.paneForKey?.(paneKey)?.pty.ptyId : undefined
  const followup = continueAfterLimit
    ? (limitMove?.followupAccepted ?? (ptyId ? mover.followupAccepted(ptyId) : null))
    : null
  const accepted = followup
    ? await withTimeoutResult(followup, TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
    : null
  return { outcome: 'moved', continued: accepted?.ok === true && accepted.value }
}

export function terminalSwitchReasonOutcome(
  result: AutomaticAccountSwitchResult | undefined,
  label: string
): TerminalLimitSwitchOutcome | undefined {
  if (!result || !('reasons' in result)) {
    return undefined
  }
  const reason = result.reasons[0]?.reason
  const reasonText = reason && automaticAccountSwitchReasonText(reason, label)
  return reasonText ? { outcome: 'unmoved', reasonText } : { outcome: 'unmoved' }
}

export async function runTerminalSwitch(args: {
  paneKey: string
  pane: AutomaticSwitchTerminalPane
  row: AgentStatusIpcPayload
  adapter: AutomaticSwitchAdapter
  limit: AutomaticSwitchTerminalLimit
  turnEndedAt: number
  account: string | null
  onward: ActiveTerminalOnward | undefined
  onwardAccount: string | undefined
  hostLaunchHome: TerminalUsageLimitDeps['hostLaunchHome']
  isCurrent: () => boolean
  setOriginalCut: (cut: AutomaticAccountSwitchCut['cut']) => void
}): Promise<AutomaticAccountSwitchResult | undefined> {
  let active = true
  const result = await withTimeoutResult(
    switchWhileCurrent({ ...args, isCurrent: () => active && args.isCurrent() }),
    TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
  )
  active = false
  return result.ok ? result.value : { reasons: [] }
}

async function switchWhileCurrent(args: Parameters<typeof runTerminalSwitch>[0]) {
  const home = await args.hostLaunchHome(args.adapter.provider)
  if (!home || !args.isCurrent()) {
    return undefined
  }
  const base = buildTerminalSwitchCut({
    paneKey: args.paneKey,
    pane: args.pane,
    row: args.row,
    terminal: args.adapter.terminal!,
    turnEndedAt: args.turnEndedAt,
    limit: args.limit,
    home,
    account: args.account
  })
  args.setOriginalCut(base.cut)
  const cut = withTerminalOnwardCut(
    base,
    args.onward?.originalCut ?? base.cut,
    args.onward,
    args.onwardAccount
  )
  const answer = await runTrackedTerminalAccountSwitch(args.adapter.provider, () =>
    args.adapter.switch({
      provider: args.adapter.provider,
      hostId: LOCAL_EXECUTION_HOST_ID,
      cuts: [cut],
      isCurrent: args.isCurrent,
      commitAtCut: async (_trigger, run) => (args.isCurrent() ? run() : undefined)
    })
  )
  return answer && 'deferred' in answer && !answer.reasons.length ? undefined : answer
}
