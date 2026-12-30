import { getManagedAccountInlineLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import {
  getCodexAccountDisplayLabel,
  normalizeCodexAccountEmail
} from '../../../../../../shared/agent-accounts/codex-account-display-label'
import {
  getCodexAccountSwitchLaneMatcher,
  isForeignMachineCodexPtyId,
  isLocalCodexSelectionLaneKey
} from '../codex-pane-selection-lane'
import type { CodexAccountSelectionTarget } from '../../../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { collectScopedCodexPanes, scanCodexPanes } from './codex-pane-scan'
import type { CodexPaneScanResult } from './codex-pane-scan'

type ActiveAccountSwitchPass = { seq: number; isLaneInScope: (laneKey: string) => boolean }
let nextAccountSwitchPassSeq = 0
let inFlightAccountSwitchPasses = 0
const registeredAccountSwitchPasses: ActiveAccountSwitchPass[] = []

function isAccountSwitchPassSupersededForLane(passSeq: number, laneKey: string): boolean {
  return registeredAccountSwitchPasses.some(
    (entry) => entry.seq > passSeq && entry.isLaneInScope(laneKey)
  )
}

type CodexRestartPromptAccounts = readonly {
  id: string
  email: string
  displayName?: string
  workspaceLabel?: string | null
}[]

/** Prompt only panes affected by the written machine/runtime selection; unrelated panes would lose input to a needless notice. */
export async function markLiveCodexSessionsForRestart(args: {
  previousAccountLabel: string
  nextAccountLabel: string
  /** Names a launch account other than the one just left. */
  resolvePreviousAccountLabel: (accountId: string | null) => string
  /** Keep account IDs: equal labels cannot distinguish switching back to the launch account from selecting a different account. */
  previousAccountId?: string | null
  nextAccountId?: string | null
  target?: CodexAccountSelectionTarget | null
  /** Host whose roster the change wrote; never inferred from focus. */
  owner: RuntimeClientTarget
  /** Set when the change cleared the selection rather than pointing it somewhere. */
  clearsEveryWslDistro?: boolean
}): Promise<void> {
  const isLaneInScope = getCodexAccountSwitchLaneMatcher({
    owner: args.owner,
    target: args.target,
    clearsEveryWslDistro: args.clearsEveryWslDistro
  })
  const passSeq = ++nextAccountSwitchPassSeq
  inFlightAccountSwitchPasses += 1
  registeredAccountSwitchPasses.push({ seq: passSeq, isLaneInScope })
  // Synchronously drop stale bulk consent and retarget unanswered notices before async inspection begins.
  useAppStore.getState().invalidateCodexNoticesForAccountChange({
    isLaneInScope,
    nextAccountId: args.nextAccountId,
    nextAccountLabel: args.nextAccountLabel
  })
  try {
    await publishLiveCodexSessionRestartNotices(args, isLaneInScope, passSeq)
  } finally {
    inFlightAccountSwitchPasses -= 1
    if (inFlightAccountSwitchPasses === 0) {
      registeredAccountSwitchPasses.length = 0
    }
  }
}

async function publishLiveCodexSessionRestartNotices(
  args: Parameters<typeof markLiveCodexSessionsForRestart>[0],
  isLaneInScope: (laneKey: string) => boolean,
  passSeq: number
): Promise<void> {
  const state = useAppStore.getState()
  const scans = await scanCodexPanes(state, {
    ptyIdFilter: null,
    isLaneInScope
  })
  const liveCodexSessionPtyIds = scans.filter((scan) => scan.eligible).map((scan) => scan.ptyId)
  if (liveCodexSessionPtyIds.length === 0) {
    return
  }

  const recordedLiveScans = scans.filter((scan) => scan.eligible && scan.laneSource === 'recorded')
  // Reauth can report null → A while the pane already launched on A; main’s per-PTY record decides staleness.
  const authoritativeStalePanes =
    recordedLiveScans.length === 0
      ? null
      : await window.api.codexAccounts
          .listStalePanes({ ptyIds: recordedLiveScans.map((scan) => scan.ptyId) })
          .catch(() => null)
  const authoritativeStaleByPtyId = authoritativeStalePanes
    ? new Map(authoritativeStalePanes.map((pane) => [pane.ptyId, pane]))
    : null
  if (authoritativeStaleByPtyId) {
    for (const scan of recordedLiveScans) {
      if (
        !authoritativeStaleByPtyId.has(scan.ptyId) &&
        !isAccountSwitchPassSupersededForLane(passSeq, scan.laneKey)
      ) {
        useAppStore.getState().clearCodexRestartNotice(scan.ptyId)
      }
    }
  }

  const labelOf = (accountId: string | null): string =>
    accountId === args.nextAccountId
      ? args.nextAccountLabel
      : args.resolvePreviousAccountLabel(accountId)
  useAppStore.getState().markCodexRestartNotices(
    scans.flatMap((scan) => {
      if (!scan.eligible || isAccountSwitchPassSupersededForLane(passSeq, scan.laneKey)) {
        return []
      }
      // Only the server's record may end the question; what this window saw is a guess.
      // A WSL host's accounts are this computer's, so its own record says nothing.
      if (scan.serverAccount && !isLocalCodexSelectionLaneKey(scan.laneKey)) {
        const { launchId, selectedId } = scan.serverAccount
        const { codexRestartNoticeByPtyId, clearCodexRestartNotice } = useAppStore.getState()
        const shown = codexRestartNoticeByPtyId[scan.ptyId]
        if (launchId === selectedId || (shown && shown.previousAccountId !== launchId)) {
          clearCodexRestartNotice(scan.ptyId)
        }
        return launchId === selectedId
          ? []
          : [
              {
                ptyId: scan.ptyId,
                previousAccountLabel: labelOf(launchId),
                nextAccountLabel: labelOf(selectedId),
                previousAccountId: launchId,
                nextAccountId: selectedId,
                laneKey: scan.laneKey
              }
            ]
      }
      if (authoritativeStaleByPtyId && scan.laneSource === 'recorded') {
        const stalePane = authoritativeStaleByPtyId.get(scan.ptyId)
        if (!stalePane) {
          return []
        }
        return [
          {
            ptyId: scan.ptyId,
            previousAccountLabel: labelOf(stalePane.launchAccountId),
            nextAccountLabel: args.nextAccountLabel,
            previousAccountId: stalePane.launchAccountId,
            nextAccountId: stalePane.activeAccountId,
            laneKey: scan.laneKey
          }
        ]
      }
      return [
        {
          ptyId: scan.ptyId,
          previousAccountLabel: args.previousAccountLabel,
          nextAccountLabel: args.nextAccountLabel,
          ...(args.previousAccountId === undefined
            ? {}
            : { previousAccountId: args.previousAccountId }),
          ...(args.nextAccountId === undefined ? {} : { nextAccountId: args.nextAccountId }),
          laneKey: scan.laneKey
        }
      ]
    })
  )
}

/** Restore notices lost across app restart while daemon PTYs retain old account env. Return inspected outcomes for bounded retries; only local host/WSL spawns can appear in the registry, which checks each recorded lane. */
export async function markRestoredStaleCodexSessionsForRestart(args?: {
  ptyIds?: readonly string[]
}): Promise<CodexPaneScanResult[]> {
  const candidatePtyIds = [
    ...new Set(
      collectScopedCodexPanes(
        useAppStore.getState(),
        args?.ptyIds ? new Set(args.ptyIds) : null
      ).flatMap(({ ptyId }) => (isForeignMachineCodexPtyId(ptyId) ? [] : [ptyId]))
    )
  ]
  if (candidatePtyIds.length === 0) {
    return []
  }
  // Ask main first so non-stale restored terminals skip process inspection; returning no scan keeps sweep retries catching switches during startup.
  const candidateStalePanes = await window.api.codexAccounts.listStalePanes({
    ptyIds: candidatePtyIds
  })
  if (candidateStalePanes.length === 0) {
    return []
  }
  const scans = await scanCodexPanes(useAppStore.getState(), {
    ptyIdFilter: new Set(candidateStalePanes.map((pane) => pane.ptyId)),
    isLaneInScope: isLocalCodexSelectionLaneKey
  })
  const liveCodexSessionPtyIds = scans.filter((scan) => scan.eligible).map((scan) => scan.ptyId)
  if (liveCodexSessionPtyIds.length === 0) {
    return scans
  }
  // Re-verify after inspection so switching back to the launch account mid-scan suppresses the notice.
  const stalePanes = await window.api.codexAccounts.listStalePanes({
    ptyIds: liveCodexSessionPtyIds
  })
  if (stalePanes.length === 0) {
    return scans
  }

  const laneByPtyId = new Map(scans.map((scan) => [scan.ptyId, scan.laneKey]))
  const resolveAccountLabel = await createCodexAccountLabelResolver()
  const noticedPtyIds = useAppStore.getState().markCodexRestartNotices(
    stalePanes.map((pane) => {
      const laneKey = laneByPtyId.get(pane.ptyId)
      return {
        ptyId: pane.ptyId,
        previousAccountLabel: resolveAccountLabel(pane.launchAccountId),
        nextAccountLabel: resolveAccountLabel(pane.activeAccountId),
        // Main decides staleness by ID; colliding labels cannot answer the store’s identity checks.
        previousAccountId: pane.launchAccountId,
        nextAccountId: pane.activeAccountId,
        ...(laneKey ? { laneKey } : {})
      }
    })
  )
  // Claim notified only if the store retained the notice; bind sweeps suppress claimed panes for the rest of the session.
  const notifiedPtyIds = new Set(noticedPtyIds)
  return scans.map((scan) => (notifiedPtyIds.has(scan.ptyId) ? { ...scan, notified: true } : scan))
}

// Same-email accounts need the same workspace or ID distinction as the switcher.
export function resolveCodexRestartPromptAccountLabel(
  knownAccounts: CodexRestartPromptAccounts,
  accountId: string | null | undefined,
  /** Read later, for an account added meanwhile. */
  laterAccounts: CodexRestartPromptAccounts = []
): string {
  if (accountId == null) {
    return cliLoginLabel('codex', translate)
  }
  const accounts = [
    ...knownAccounts,
    ...laterAccounts.filter((later) => !knownAccounts.some((known) => known.id === later.id))
  ]
  const account = accounts.find((entry) => entry.id === accountId)
  if (!account) {
    return translate('auto.lib.codex.session.restart.9f0b1c2d3e', 'Codex account')
  }
  const email = normalizeCodexAccountEmail(account.email)
  const sharesEmail = accounts.some(
    (entry) => entry.id !== account.id && normalizeCodexAccountEmail(entry.email) === email
  )
  return sharesEmail
    ? getCodexAccountDisplayLabel(account, accounts)
    : getManagedAccountInlineLabel(account)
}

async function createCodexAccountLabelResolver(): Promise<(accountId: string | null) => string> {
  // Known account IDs still support prompts when roster/email lookup fails.
  const accounts = await window.api.codexAccounts.list().catch(() => null)
  return (accountId) => resolveCodexRestartPromptAccountLabel(accounts?.accounts ?? [], accountId)
}
