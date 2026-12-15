// Join holder layout with PTY registry into mirror-shaped tab/leaf records (census U15).
// Write mutations to fact owners—PTY connection/output/tail or title/status tracker—then reproject.

import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  applyPlainShellDisambiguation,
  disambiguatePlainShellTabTitles,
  type PlainShellDisambiguatedLabel
} from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  paneKeyOf,
  tabsInOrder,
  type LayoutTerminalTab
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { PaneTerminalFact } from '../../../../shared/workspace-layout/commands/workspace-layout-pane-status'
import { resolveWorkspaceSelection } from '../../../../shared/workspace-layout/client-views/workspace-layout-views'
import { pickStoredFields } from '../../../../shared/workspace-layout/persistence/stored-record-fields'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import type { RuntimeLeafRecord, RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'
import { getPtyTerminalState } from '../wait/terminal-wait-results'

export type RuntimeLeafProjection = {
  tabs: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>
  leaves: ReadonlyMap<string, Readonly<RuntimeLeafRecord>>
  leavesByPtyId: ReadonlyMap<string, readonly Readonly<RuntimeLeafRecord>[]>
}

/** The facts a leaf record shows of its terminal; the PTY record owns every one of them. */
export const RUNTIME_LEAF_PTY_FACT_FIELDS = [
  'lastOutputAt',
  'lastExitCode',
  'lastExitCause',
  'tailBuffer',
  'tailTranscriptBuffer',
  'tailTranscriptChars',
  'tailPartialLine',
  'tailPendingAnsi',
  'tailRedrawCursor',
  'tailTruncated',
  'tailLinesTotal',
  'tailPreview',
  'waitBlockedAt',
  'lastAgentStatus',
  'lastAgentStatusObservedLive',
  'lastOscTitle',
  'lastOscTitleAt'
] as const satisfies readonly (keyof RuntimePtyWorktreeRecord & keyof RuntimeLeafRecord)[]

export type RuntimeLeafPtyFacts = Pick<
  RuntimePtyWorktreeRecord,
  'connected' | (typeof RUNTIME_LEAF_PTY_FACT_FIELDS)[number]
>

/** A leaf with no registered terminal. */
const NO_PTY_FACTS: Omit<RuntimeLeafPtyFacts, 'connected'> = {
  lastOutputAt: null,
  lastExitCode: null,
  lastExitCause: null,
  tailBuffer: EMPTY_TAIL_LINE_RING,
  tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
  tailTranscriptChars: 0,
  tailPartialLine: '',
  tailPendingAnsi: '',
  tailRedrawCursor: null,
  tailTruncated: false,
  tailLinesTotal: 0,
  tailPreview: '',
  waitBlockedAt: null,
  lastAgentStatus: null,
  lastAgentStatusObservedLive: false,
  lastOscTitle: null,
  lastOscTitleAt: null
}

/** The PTY registry: records by PTY id and the host's liveness verdicts. */
export type RuntimePtyRegistryView = {
  ptysById: ReadonlyMap<string, RuntimeLeafPtyFacts>
  livenessOf: (ptyId: string) => PtyLivenessVerdict | null
}

/** Date neutral agent-title resets on the PTY clock for OSC comparison. Renderer owns shell/interrupt resets; main sees inferInterrupt/reconcileEndedProcess, but no title-only interrupt yet. */
export type PaneTitleReset = { title: string; at: number }

export type RuntimeLeafProjectionInput = RuntimePtyRegistryView & {
  /** Pane key → the pane's latest neutral title reset. */
  paneTitleResets: (paneKey: string) => PaneTitleReset | null
  /** Each partition the holder loaded, with the desktop's focused panes and the live tab titles. */
  partitions: readonly LoadedWorkspaceLayoutRead[]
  generatedTitlesEnabled: boolean
  /** The last projection: `ptyGeneration` counts a leaf's terminal changes across projections. */
  previous: RuntimeLeafProjection | null
}

/** The mirror's leaf key. */
export function runtimeLeafKey(tabId: string, leafId: string): string {
  return `${tabId}::${leafId}`
}

/** The registry's word on a bound terminal, for pane status; disconnect without exit is unverifiable. */
export function paneTerminalFact(
  ptyId: string | null,
  registry: RuntimePtyRegistryView
): PaneTerminalFact {
  if (ptyId === null) {
    return null
  }
  const verdict = registry.livenessOf(ptyId)
  if (verdict) {
    return verdict.status
  }
  const pty = registry.ptysById.get(ptyId)
  if (!pty) {
    return null
  }
  const state = getPtyTerminalState(pty)
  return state === 'running' ? 'live' : state === 'exited' ? 'exited' : 'unverifiable'
}

/** The newer of the PTY's OSC title and a neutral reset, as the window's pane title is today. */
function latestPaneTitle(
  pty: RuntimeLeafPtyFacts | undefined,
  reset: PaneTitleReset | null
): { title: string | null; at: number | null } {
  const osc = { title: pty?.lastOscTitle ?? null, at: pty?.lastOscTitleAt ?? null }
  return reset && (osc.at === null || reset.at > osc.at) ? reset : osc
}

function projectLeaf(
  tab: LayoutTerminalTab,
  base: {
    worktreeId: string
    leafId: string
    ptyId: string | null
    liveTitle: string
    disambiguatedTitle?: PlainShellDisambiguatedLabel
  },
  input: RuntimeLeafProjectionInput
): RuntimeLeafRecord {
  const { ptyId, leafId } = base
  const pty = ptyId === null ? undefined : input.ptysById.get(ptyId)
  // Only proven exits disconnect; missing PTY records remain disconnected because the holder cannot reconstruct window transport facts.
  const connected =
    ptyId !== null && pty !== undefined && input.livenessOf(ptyId)?.status !== 'exited'
  const previous = input.previous?.leaves.get(runtimeLeafKey(tab.entityId, leafId))
  const paneTitle = latestPaneTitle(pty, input.paneTitleResets(paneKeyOf(tab.entityId, leafId)))
  const paneLiveTitle = paneTitle.title ?? base.liveTitle
  return {
    tabId: tab.entityId,
    worktreeId: base.worktreeId,
    leafId,
    // Holder leaves have no renderer pane; use the runtime-created sentinel -1.
    paneRuntimeId: -1,
    ptyId,
    // Date title evidence itself, not the sync that relayed it.
    paneTitle: paneTitle.title,
    paneTitleUpdatedAt: paneTitle.at,
    title: applyPlainShellDisambiguation(
      {
        ...tab,
        title: paneLiveTitle,
        defaultTitle: tab.terminal.defaultTitle,
        launchAgent: tab.terminal.launchAgent,
        startupCwd: tab.terminal.startupCwd,
        worktreeId: base.worktreeId
      },
      input.generatedTitlesEnabled,
      base.disambiguatedTitle,
      paneLiveTitle
    ),
    ptyGeneration:
      previous && previous.ptyId !== ptyId
        ? previous.ptyGeneration + 1
        : (previous?.ptyGeneration ?? 0),
    ...NO_PTY_FACTS,
    ...(pty ? pickStoredFields(pty, RUNTIME_LEAF_PTY_FACT_FIELDS) : {}),
    connected,
    // Holder graph is always ready; connected leaves are writable.
    writable: connected
  }
}

/** A pane of a terminal tab in the holder's model, before any PTY fact is joined. */
export type RuntimeSurfacePane = {
  tab: LayoutTerminalTab
  worktreeId: string
  leafId: string
  ptyId: string | null
  liveTitle: string
  disambiguatedTitle?: PlainShellDisambiguatedLabel
}

/** The holder's terminal tabs and panes in tab and pane order; the layout half of the projection. */
export function projectRuntimeSurfaces(
  partitions: RuntimeLeafProjectionInput['partitions'],
  generatedTitlesEnabled: boolean
): { tabs: Map<string, Readonly<RuntimeSyncedTab>>; panes: RuntimeSurfacePane[] } {
  const tabs = new Map<string, Readonly<RuntimeSyncedTab>>()
  const panes: RuntimeSurfacePane[] = []
  for (const { layout, desktopView, facts } of partitions) {
    for (const [key, workspace] of Object.entries(layout.workspaces)) {
      const selection = resolveWorkspaceSelection(desktopView, key, workspace)
      const orderedTabs = tabsInOrder(workspace)
      const disambiguatedTitles = disambiguatePlainShellTabTitles(
        orderedTabs.flatMap((tab) =>
          tab.kind === 'terminal'
            ? [
                {
                  ...tab,
                  id: tab.entityId,
                  title: facts.terminalRows[tab.entityId]?.title ?? tab.terminal.defaultTitle ?? '',
                  defaultTitle: tab.terminal.defaultTitle,
                  launchAgent: tab.terminal.launchAgent,
                  startupCwd: tab.terminal.startupCwd,
                  worktreeId: workspace.worktreeId
                }
              ]
            : []
        ),
        generatedTitlesEnabled
      )
      for (const tab of orderedTabs) {
        if (tab.kind !== 'terminal') {
          continue
        }
        const liveTitle = facts.terminalRows[tab.entityId]?.title ?? tab.terminal.defaultTitle ?? ''
        const disambiguatedTitle = disambiguatedTitles.get(tab.entityId)
        tabs.set(tab.entityId, {
          tabId: tab.entityId,
          worktreeId: workspace.worktreeId,
          title: applyPlainShellDisambiguation(
            {
              ...tab,
              title: liveTitle,
              defaultTitle: tab.terminal.defaultTitle,
              launchAgent: tab.terminal.launchAgent,
              startupCwd: tab.terminal.startupCwd,
              worktreeId: workspace.worktreeId
            },
            generatedTitlesEnabled,
            disambiguatedTitle,
            liveTitle
          ),
          activeLeafId: selection.panes[tab.entityId]?.activeLeafId ?? null,
          layout: tab.panes.root
        })
        const leafIds = collectLayoutLeafIdsInOrder(tab.panes.root)
        const soleLeaf = leafIds.length === 1
        for (const leafId of leafIds) {
          const ptyId = workspace.leaves?.[leafId]?.ptyId ?? null
          panes.push({
            tab,
            worktreeId: workspace.worktreeId,
            leafId,
            ptyId,
            liveTitle,
            ...(soleLeaf && disambiguatedTitle ? { disambiguatedTitle } : {})
          })
        }
      }
    }
  }
  return { tabs, panes }
}

export function projectRuntimeLeafRecords(
  input: RuntimeLeafProjectionInput
): RuntimeLeafProjection {
  const { tabs, panes } = projectRuntimeSurfaces(input.partitions, input.generatedTitlesEnabled)
  const leaves = new Map<string, Readonly<RuntimeLeafRecord>>()
  const leavesByPtyId = new Map<string, Readonly<RuntimeLeafRecord>[]>()
  for (const { tab, ...base } of panes) {
    const leaf = projectLeaf(tab, base, input)
    leaves.set(runtimeLeafKey(tab.entityId, base.leafId), leaf)
    if (base.ptyId !== null) {
      leavesByPtyId.set(base.ptyId, [...(leavesByPtyId.get(base.ptyId) ?? []), leaf])
    }
  }
  return { tabs, leaves, leavesByPtyId }
}
