import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  codexDestinationAccountKey,
  resolveCodexBulkRuntimeLaneKey
} from '@/components/status-bar/accounts/codex-restart-status-summary'
import { createAccountRestartStartupLookupCache } from '@/lib/agent-session/accounts/agent-account-restart-startup'
import { isForeignMachineCodexPtyId } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import { hasRegisteredRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import type { CodexRestartConsent } from '@/store/terminals/terminal-contracts'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { ptyDataHandlers } from '../pty-transport/shutdown/pty-shutdown-data-suspension'
import { awaitsCodexRestartAnswer } from './codex-restart-notice-state'
import {
  assessCodexBulkCandidateRisk,
  type FrozenCodexBulkCandidate,
  type FrozenCodexBulkRestartSnapshot
} from './codex-bulk-restart-scope'

export type RevalidatedCodexBulkRestartResult =
  | { kind: 'empty' }
  | { kind: 'renew-consent'; updatedSnapshot: FrozenCodexBulkRestartSnapshot }
  | { kind: 'ready'; survivors: FrozenCodexBulkCandidate[] }

export function isUnmountedForeignCodexPane(
  ptyId: string,
  tabId: string,
  worktreeId: string
): boolean {
  return (
    isForeignMachineCodexPtyId(ptyId) &&
    !ptyDataHandlers.has(ptyId) &&
    !hasRegisteredRuntimeTerminalTab(tabId, worktreeId)
  )
}

/** Rechecks a frozen confirmation snapshot without expanding; requires renewed consent if risk escalated. */
export function revalidateFrozenCodexBulkRestart(
  state: AppState,
  snapshot: FrozenCodexBulkRestartSnapshot
): RevalidatedCodexBulkRestartResult {
  const lookupCache = createAccountRestartStartupLookupCache(state)
  const tabsByWorktreeAndId = new Map<string, Map<string, TerminalTab>>()
  const survivors: FrozenCodexBulkCandidate[] = []
  const survivingWorktrees = new Set<string>()
  let freshCount = 0
  let busyCount = 0
  let uncertainCount = 0
  let unmountedForeignCount = 0
  let needsRenewedConsent = false

  for (const frozen of snapshot.candidates) {
    if (!isOwnWorkspaceKey(frozen.worktreeId)) {
      continue
    }
    let worktreeTabs = tabsByWorktreeAndId.get(frozen.worktreeId)
    if (!worktreeTabs) {
      worktreeTabs = new Map(
        (state.tabsByWorktree[frozen.worktreeId] ?? []).map((tab) => [tab.id, tab])
      )
      tabsByWorktreeAndId.set(frozen.worktreeId, worktreeTabs)
    }
    const tab = worktreeTabs.get(frozen.tabId)
    if (!tab) {
      continue
    }
    const stillBound =
      frozen.leafId !== null
        ? state.terminalLayoutsByTabId[frozen.tabId]?.ptyIdsByLeafId?.[frozen.leafId] ===
          frozen.ptyId
        : (state.ptyIdsByTabId[frozen.tabId] ?? []).includes(frozen.ptyId)
    const notice = state.codexRestartNoticeByPtyId[frozen.ptyId]
    if (
      !stillBound ||
      !notice ||
      !awaitsCodexRestartAnswer(notice) ||
      resolveCodexBulkRuntimeLaneKey(frozen.ptyId, notice.laneKey) !== snapshot.runtimeLaneKey ||
      codexDestinationAccountKey(notice) !== snapshot.destinationKey
    ) {
      continue
    }
    const risk = assessCodexBulkCandidateRisk(
      state,
      {
        ptyId: frozen.ptyId,
        worktreeId: frozen.worktreeId,
        tabId: frozen.tabId,
        leafId: frozen.leafId,
        startupCwd: tab.startupCwd ?? null,
        shellOverride: tab.shellOverride
      },
      lookupCache
    )
    if ((risk.isBusy && !frozen.wasBusyOrUncertain) || (risk.isFresh && !frozen.wasFresh)) {
      needsRenewedConsent = true
    }
    survivingWorktrees.add(frozen.worktreeId)
    freshCount += risk.isFresh ? 1 : 0
    busyCount += risk.isBusy ? 1 : 0
    uncertainCount += risk.isUncertain ? 1 : 0
    unmountedForeignCount += risk.isUnmountedForeign ? 1 : 0
    survivors.push({
      ...frozen,
      wasBusyOrUncertain: frozen.wasBusyOrUncertain || risk.isBusy || risk.isUncertain,
      wasFresh: frozen.wasFresh || risk.isFresh
    })
  }
  if (survivors.length === 0) {
    return { kind: 'empty' }
  }
  if (needsRenewedConsent) {
    return {
      kind: 'renew-consent',
      updatedSnapshot: {
        ...snapshot,
        candidates: survivors,
        worktreeCount: survivingWorktrees.size,
        freshCount,
        busyCount,
        uncertainCount,
        unmountedForeignCount
      }
    }
  }
  return { kind: 'ready', survivors }
}

/** Queues validated bulk Codex restarts with bound consent and emits one truthful status toast. */
export function queueValidatedCodexBulkRestarts(
  state: AppState,
  args: {
    originPtyId: string
    runtimeLaneKey: string
    destinationAccount: { id?: string | null; label: string }
    survivors: readonly FrozenCodexBulkCandidate[]
  }
): void {
  if (args.survivors.length === 0) {
    return
  }
  const codexConsentByPtyId: Record<string, CodexRestartConsent> = {}
  const ptyIds: string[] = []
  let deferredRemoteCount = 0
  for (const survivor of args.survivors) {
    ptyIds.push(survivor.ptyId)
    deferredRemoteCount += isUnmountedForeignCodexPane(
      survivor.ptyId,
      survivor.tabId,
      survivor.worktreeId
    )
      ? 1
      : 0
    codexConsentByPtyId[survivor.ptyId] = {
      originalPtyId: survivor.ptyId,
      ...(args.destinationAccount.id === undefined
        ? {}
        : { nextAccountId: args.destinationAccount.id }),
      nextAccountLabel: args.destinationAccount.label,
      runtimeLaneKey: args.runtimeLaneKey,
      tabId: survivor.tabId,
      leafId: survivor.leafId,
      wasBusyOrUncertain: survivor.wasBusyOrUncertain,
      wasFresh: survivor.wasFresh,
      focusOnRestart: survivor.ptyId === args.originPtyId
    }
  }
  state.queuePaneAccountRestarts(ptyIds, 'codex', { codexConsentByPtyId })
  const totalCount = ptyIds.length
  const account = args.destinationAccount.label
  if (totalCount === deferredRemoteCount) {
    toast.info(
      translate(
        'terminal.codexRestart.bulkQueuedRemote',
        'Queued {{count}} remote Codex sessions to restart on {{account}} when opened.',
        {
          count: deferredRemoteCount,
          account,
          defaultValue_one:
            'Queued {{count}} remote Codex session to restart on {{account}} when opened.'
        }
      )
    )
    return
  }
  const title = translate(
    'terminal.codexRestart.bulkRestarting',
    'Restarting {{count}} Codex sessions on {{account}}.',
    {
      count: totalCount,
      account,
      defaultValue_one: 'Restarting {{count}} Codex session on {{account}}.'
    }
  )
  toast.info(
    title,
    deferredRemoteCount > 0
      ? {
          description: translate(
            'terminal.codexRestart.bulkDeferredRemoteNote',
            '{{count}} remote sessions will restart when opened.',
            {
              count: deferredRemoteCount,
              defaultValue_one: '{{count}} remote session will restart when opened.'
            }
          )
        }
      : undefined
  )
}

export function formatCodexBulkConfirmationDetail(
  snapshot: FrozenCodexBulkRestartSnapshot,
  t: typeof translate
): string {
  const parts: string[] = []
  if (snapshot.worktreeCount > 1) {
    parts.push(
      t('terminal.codexRestart.confirmWorkspaces', '{{count}} workspaces', {
        count: snapshot.worktreeCount,
        defaultValue_one: '{{count}} workspace'
      })
    )
  }
  if (snapshot.freshCount > 0) {
    parts.push(
      t('terminal.codexRestart.confirmFreshSessions', '{{count}} start a new chat', {
        count: snapshot.freshCount,
        defaultValue_one: '{{count}} starts a new chat'
      })
    )
  }
  if (snapshot.busyCount > 0) {
    parts.push(
      t('terminal.codexRestart.confirmBusySessions', '{{count}} busy', {
        count: snapshot.busyCount
      })
    )
  } else if (
    snapshot.worktreeCount <= 1 &&
    snapshot.freshCount === 0 &&
    snapshot.uncertainCount > 0
  ) {
    parts.push(t('terminal.codexRestart.confirmActivityUnverified', 'Activity unverified'))
  }
  if (snapshot.busyCount > 0 || snapshot.uncertainCount > 0 || snapshot.worktreeCount > 1) {
    parts.push(t('terminal.codexRestart.confirmRunningTasksMayStop', 'Running tasks may stop'))
  }
  return parts.join(' · ')
}
