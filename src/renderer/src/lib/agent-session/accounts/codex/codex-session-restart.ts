import { getManagedAccountInlineLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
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
import type { CodexRestartNoticeAccount } from '@/store/terminals/pty/codex-restart-notice-account-identity'

type ActiveAccountSwitchPass = {
  seq: number
  isLaneInScope: (laneKey: string) => boolean
  launchAccounts: ReadonlyMap<string, CodexRestartNoticeAccount>
}
let nextAccountSwitchPassSeq = 0
let inFlightAccountSwitchPasses = 0
const registeredAccountSwitchPasses: ActiveAccountSwitchPass[] = []

function isAccountSwitchPassSupersededForLane(passSeq: number, laneKey: string): boolean {
  return registeredAccountSwitchPasses.some(
    (entry) => entry.seq > passSeq && entry.isLaneInScope(laneKey)
  )
}

/** A terminal keeps its launch account, so what the earliest running switch noted still holds. */
function notedLaunchAccount(ptyId: string, laneKey: string): CodexRestartNoticeAccount | undefined {
  return registeredAccountSwitchPasses
    .find((pass) => pass.isLaneInScope(laneKey) && pass.launchAccounts.has(ptyId))
    ?.launchAccounts.get(ptyId)
}

/** Prompt only panes affected by the written machine/runtime selection; unrelated panes would lose input to a needless notice. */
export async function markLiveCodexSessionsForRestart(args: {
  previousAccountLabel: string
  nextAccountLabel: string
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
  const state = useAppStore.getState()
  // Before the invalidation below: it drops the notice of a pane that is back on its launch account.
  const launchAccounts = new Map(
    collectScopedCodexPanes(state, null).map(({ ptyId }) => {
      const notice = state.codexRestartNoticeByPtyId[ptyId]
      const { previousAccountId: id, previousAccountLabel: label } = notice ?? args
      return [ptyId, { id, label }]
    })
  )
  registeredAccountSwitchPasses.push({ seq: passSeq, isLaneInScope, launchAccounts })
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

  useAppStore.getState().markCodexRestartNotices(
    scans.flatMap((scan) => {
      if (!scan.eligible || isAccountSwitchPassSupersededForLane(passSeq, scan.laneKey)) {
        return []
      }
      const launch = notedLaunchAccount(scan.ptyId, scan.laneKey)
      if (!launch) {
        return []
      }
      if (authoritativeStaleByPtyId && scan.laneSource === 'recorded') {
        const stalePane = authoritativeStaleByPtyId.get(scan.ptyId)
        if (!stalePane) {
          return []
        }
        return [
          {
            ptyId: scan.ptyId,
            // Main's record outranks what this window noted, so the name must fit its id.
            previousAccountLabel:
              stalePane.launchAccountId === args.previousAccountId
                ? args.previousAccountLabel
                : launch.label,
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
          previousAccountLabel: launch.label,
          nextAccountLabel: args.nextAccountLabel,
          ...(launch.id === undefined ? {} : { previousAccountId: launch.id }),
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
  accounts: readonly {
    id: string
    email: string
    displayName?: string
    workspaceLabel?: string | null
  }[],
  accountId: string | null | undefined
): string {
  if (accountId == null) {
    return translate('auto.lib.codex.session.restart.4bd4a3a9c7', 'System default')
  }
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
