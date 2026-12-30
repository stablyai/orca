import {
  confirmRuntimeTerminalForegroundProcess,
  inspectRuntimeTerminalProcess
} from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { isShellProcess } from '../../../../../../shared/agent-status/process/shell-process-detection'
import {
  isCodexForegroundProcess,
  isCodexRestartEligiblePane
} from './codex-pane-restart-eligibility'
import { isClientOnlyUnverifiableInspection } from '../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type {
  TerminalCodexAccount,
  TerminalProcessInspection as RuntimeTerminalProcessInspection
} from '../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import {
  isForeignMachineCodexPtyId,
  resolveCodexPaneSelectionLane
} from '../codex-pane-selection-lane'
import type { AppState } from '@/store/types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'

export type CodexPaneScanResult = {
  ptyId: string
  /** The pane may be shown a restart prompt (see isCodexRestartEligiblePane). */
  eligible: boolean
  /** Inspection failed or the handle was stale, so a later read may answer differently. */
  inconclusive: boolean
  /** Orca launched Codex in this tab, so a shell foreground can still be reattach settle. */
  launchedCodex: boolean
  notified: boolean
  laneKey: string
  laneSource: 'recorded' | 'derived'
  /** What the terminal's own server recorded; absent on older servers. */
  serverAccount?: TerminalCodexAccount
}

/** Batch main’s recorded spawn lanes; absent old/web preload methods or registry failures must fall back to derivation rather than suppress notices. */
async function readRecordedCodexPaneLanes(
  ptyIds: readonly string[]
): Promise<Record<string, string>> {
  // Only daemon host spawns have registry entries; foreign lookups are guaranteed misses.
  const localPtyIds = ptyIds.filter((ptyId) => !isForeignMachineCodexPtyId(ptyId))
  if (localPtyIds.length === 0) {
    return {}
  }
  const listRecordedPaneLanes = window.api.codexAccounts.listRecordedPaneLanes
  // Older preloads lack this optional method; treat that as no records rather than scan failure.
  if (typeof listRecordedPaneLanes !== 'function') {
    return {}
  }
  return await listRecordedPaneLanes({ ptyIds: localPtyIds }).catch(() => ({}))
}

/** Fresh-scan shell readings only for Orca-launched Codex panes (#11064); cached shell flaps can lose the one-time notice. Only affirmative Codex evidence reverses ineligibility, not null or confirmed shell. */
async function isConfirmedCodexForegroundDespiteShellReading(
  ptyId: string,
  launchAgent: TuiAgent | undefined,
  inspection: RuntimeTerminalProcessInspection
): Promise<boolean> {
  if (
    launchAgent !== 'codex' ||
    isClientOnlyUnverifiableInspection(inspection) ||
    inspection.foregroundProcess === null ||
    !isShellProcess(inspection.foregroundProcess)
  ) {
    return false
  }
  const confirmed = await confirmRuntimeTerminalForegroundProcess(ptyId)
  return isCodexForegroundProcess(confirmed)
}

export function collectScopedCodexPanes(
  state: AppState,
  ptyIdFilter: ReadonlySet<string> | null
): { tab: AppState['tabsByWorktree'][string][number]; ptyId: string }[] {
  return ownWorkspaceValues(state.tabsByWorktree)
    .flat()
    .flatMap((tab) =>
      (state.ptyIdsByTabId[tab.id] ?? [])
        .filter((ptyId) => ptyIdFilter === null || ptyIdFilter.has(ptyId))
        .map((ptyId) => ({ tab, ptyId }))
    )
}

/** Filter lanes before process inspection: remote reads cost up to 15s and cannot justify a local-switch notice that swallows their input. */
export async function scanCodexPanes(
  state: AppState,
  args: {
    ptyIdFilter: ReadonlySet<string> | null
    isLaneInScope: (laneKey: string) => boolean
  }
): Promise<CodexPaneScanResult[]> {
  const panes = collectScopedCodexPanes(state, args.ptyIdFilter)
  const recordedLanes = await readRecordedCodexPaneLanes(panes.map((pane) => pane.ptyId))

  const ptyIds = Object.keys(recordedLanes).filter((id) => {
    const lane = recordedLanes[id]
    return lane.startsWith('wsl:') && args.isLaneInScope(lane)
  })
  const read = ptyIds.length > 0 && window.api.codexAccounts.listWslForegroundPanes
  const foreground: Record<string, boolean> = read ? await read({ ptyIds }).catch(() => ({})) : {}

  // Labels can remain fallback names; use live process evidence plus recorded launchAgent to find Codex.
  return Promise.all(
    panes.map(async ({ tab, ptyId }) => {
      const lane = resolveCodexPaneSelectionLane({
        state,
        tab,
        ptyId,
        recordedLaneKey: recordedLanes[ptyId]
      })
      const inScope = args.isLaneInScope(lane.laneKey)
      if (!inScope || (lane.source === 'recorded' && lane.laneKey.startsWith('wsl:'))) {
        return {
          ptyId,
          eligible: inScope && foreground[ptyId] === true,
          inconclusive: inScope && foreground[ptyId] === undefined,
          launchedCodex: inScope && tab.launchAgent === 'codex',
          notified: false,
          laneKey: lane.laneKey,
          laneSource: lane.source
        }
      }
      const inspection = await inspectRuntimeTerminalProcess(ptyId).then(
        (result) => result,
        // Why: one stale remote pane must not hide restart notices for other confirmed Codex panes.
        () => null
      )
      const eligible =
        inspection !== null &&
        (isCodexRestartEligiblePane({ inspection, launchAgent: tab.launchAgent }) ||
          (await isConfirmedCodexForegroundDespiteShellReading(ptyId, tab.launchAgent, inspection)))
      return {
        ptyId,
        eligible,
        inconclusive: inspection === null || isClientOnlyUnverifiableInspection(inspection),
        ...(inspection?.codexAccount ? { serverAccount: inspection.codexAccount } : {}),
        launchedCodex: tab.launchAgent === 'codex',
        notified: false,
        laneKey: lane.laneKey,
        laneSource: lane.source
      }
    })
  )
}
