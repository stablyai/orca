import { getManagedAccountInlineLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import {
  getCodexAccountDisplayLabel,
  normalizeCodexAccountEmail
} from '../../../../../../shared/agent-accounts/codex-account-display-label'
import {
  getCodexAccountSwitchLaneMatcher,
  isLocalCodexSelectionLaneKey,
  selectedCodexAccountIdForLane
} from '../codex-pane-selection-lane'
import { scanCodexPanes } from './codex-pane-scan'
import type { CodexPaneScanResult } from './codex-pane-scan'
import type { CodexAccountSelectionTarget } from '../../../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
export type { CodexPaneScanResult } from './codex-pane-scan'

type ActiveAccountSwitchPass = { seq: number; isLaneInScope: (laneKey: string) => boolean }
let nextAccountSwitchPassSeq = 0
let inFlightAccountSwitchPasses = 0
const registeredAccountSwitchPasses: ActiveAccountSwitchPass[] = []

function isAccountSwitchPassSupersededForLane(passSeq: number, laneKey: string): boolean {
  return registeredAccountSwitchPasses.some(
    (entry) => entry.seq > passSeq && entry.isLaneInScope(laneKey)
  )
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

  useAppStore.getState().markCodexRestartNotices(
    scans.flatMap((scan) => {
      if (!scan.eligible || isAccountSwitchPassSupersededForLane(passSeq, scan.laneKey)) {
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
            previousAccountLabel: args.previousAccountLabel,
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
  isSuppressed?: (ptyId: string) => boolean
}): Promise<CodexPaneScanResult[]> {
  const state = useAppStore.getState()
  const scans = await scanCodexPanes(state, {
    ptyIdFilter: args?.ptyIds ? new Set(args.ptyIds) : null,
    isLaneInScope: isLocalCodexSelectionLaneKey
  })
  const liveScans = scans.filter((scan) => scan.eligible)
  const liveCodexSessionPtyIds = liveScans.map((scan) => scan.ptyId)
  if (liveCodexSessionPtyIds.length === 0) {
    return scans
  }
  const selectionState = useAppStore.getState()
  const selectionBeforeRead = new Map(
    liveScans.map((scan) => [
      scan.ptyId,
      selectedCodexAccountIdForLane(selectionState.settings, scan.laneKey)
    ])
  )
  const stalePanes = await window.api.codexAccounts.listStalePanes({
    ptyIds: liveCodexSessionPtyIds
  })
  if (stalePanes.length === 0) {
    return scans
  }

  const laneByPtyId = new Map(scans.map((scan) => [scan.ptyId, scan.laneKey]))
  const resolveAccountLabel = await createCodexAccountLabelResolver()
  const stateAtCommit = useAppStore.getState()
  const selectionChangedPtyIds = new Set<string>()
  const activeStalePanes = stalePanes.filter((pane) => {
    if (args?.isSuppressed?.(pane.ptyId)) {
      return false
    }
    const laneKey = laneByPtyId.get(pane.ptyId)
    if (
      laneKey !== undefined &&
      selectedCodexAccountIdForLane(stateAtCommit.settings, laneKey) !==
        selectionBeforeRead.get(pane.ptyId)
    ) {
      selectionChangedPtyIds.add(pane.ptyId)
      return false
    }
    return true
  })
  const noticedPtyIds = stateAtCommit.markCodexRestartNotices(
    activeStalePanes.map((pane) => {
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
  return scans.map((scan) => {
    if (notifiedPtyIds.has(scan.ptyId)) {
      return { ...scan, notified: true }
    }
    return selectionChangedPtyIds.has(scan.ptyId) ? { ...scan, retry: true } : scan
  })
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
