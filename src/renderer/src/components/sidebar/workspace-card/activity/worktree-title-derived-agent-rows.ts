import type { TitleDerivedAgentRowsInput } from './title-derived-agent-row-input'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import {
  isClaudeManagementTitle,
  isCursorAgentTitle
} from '../../../../../../shared/agent-status/title/agent-title-core'

import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import { getAgentLabel } from '../../../../../../shared/agent-status/title/agent-title-identity'
import { jcodePaneTitleStatus } from '../../../../../../shared/agent-status/title/providers/jcode-terminal-title'
import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext,
  AgentStatusState,
  AgentType
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { FIRST_PANE_ID } from '../../../../../../shared/workspace-layout/pane-key'
import {
  resolveRuntimePaneTitleLeafIdFromRoot,
  resolveRuntimePaneTitleLeafIdFromSparseSlots,
  collectRuntimePaneLeafIds,
  liveSlotIdsAreDense
} from '../../../../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import {
  resolveRootlessTerminalLayoutLeafId
} from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../../shared/workspace-layout/stable-pane-id'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  normalizeCompatibleAgentTitleForOwner,
  resolveCompatibleAgentTypeForOwner,
  type CompatibleAgentOwnerOptions
} from '../../../../../../shared/agent-status/title/agent-title-owner'
import { resolvePaneAgentOwner } from '../../../../../../shared/agent-status/identity/pane-agent-owner'
import {
  resolveTitleDerivedAgentType,
  resolveTitleDerivedPaneAgent,
  TITLE_AGENT_LABEL_TO_TYPE,
  type TitleDerivedPaneForeground
} from './title-derived-pane-agent-identity'
import { translate } from '@/i18n/i18n'

/** Title snapshots use one restart-stable authority; revisions are comparable only within it, never across authorities. */
export const TITLE_DERIVED_AGENT_ROW_AUTHORITY_ID = 'renderer-title-projection'

const EMPTY_RUNTIME_TITLES: Record<string, Record<number, string>> = {}
const EMPTY_LIVE_PTY_IDS: Record<string, string[]> = {}
const EMPTY_TERMINAL_LAYOUTS: Record<string, TerminalLayoutSnapshot | undefined> = {}
const EMPTY_PANE_FOREGROUND: Record<string, TitleDerivedPaneForeground> = {}
const EMPTY_LAYOUT: TerminalLayoutSnapshot = {
  root: null,
  activeLeafId: null,
  expandedLeafId: null
}

export function buildTitleDerivedAgentRows(args: TitleDerivedAgentRowsInput): DashboardAgentRow[] {
  const rows: DashboardAgentRow[] = []
  const runtimePaneTitlesByTabId = args.runtimePaneTitlesByTabId ?? EMPTY_RUNTIME_TITLES
  const ptyIdsByTabId = args.ptyIdsByTabId ?? EMPTY_LIVE_PTY_IDS
  const terminalLayoutsByTabId = args.terminalLayoutsByTabId ?? EMPTY_TERMINAL_LAYOUTS
  const paneForegroundAgentByPaneKey = args.paneForegroundAgentByPaneKey ?? EMPTY_PANE_FOREGROUND

  for (const tab of args.tabs) {
    const ptyIds = ptyIdsByTabId[tab.id] ?? []
    if (!tabHasLivePty(ptyIdsByTabId, tab.id)) {
      continue
    }
    const layout = terminalLayoutsByTabId[tab.id]
    const paneTitles = runtimePaneTitlesByTabId[tab.id]
    const paneTitleEntries =
      paneTitles && Object.keys(paneTitles).length > 0
        ? Object.entries(paneTitles).sort(([a], [b]) => {
            const paneIdA = Number(a)
            const paneIdB = Number(b)
            const isLiveA = paneIdA >= FIRST_PANE_ID
            return isLiveA !== paneIdB >= FIRST_PANE_ID ? (isLiveA ? -1 : 1) : paneIdA - paneIdB
          })
        : []

    const leafIds = collectRuntimePaneLeafIds(layout?.root ?? null)
    const titlesByLeafId = new Map<string, { title: string; runtimePaneId?: number }>()

    if (paneTitleEntries.length > 0) {
      const liveSlotIds = paneTitleEntries
        .map(([paneId]) => Number(paneId))
        .filter((paneId) => paneId >= FIRST_PANE_ID)
      const liveSlotsAreDense = liveSlotIdsAreDense(liveSlotIds, leafIds.length)
      const rootlessLeafId =
        leafIds.length === 0 &&
        paneTitleEntries.length === 1 &&
        liveSlotIds.length === 1 &&
        ptyIds.length === 1 &&
        layout &&
        !layout.root &&
        Object.keys(layout.ptyIdsByLeafId ?? {}).filter(isTerminalLeafId).length === 0
          ? resolveRootlessTerminalLayoutLeafId(layout)
          : null
      for (const [paneId, title] of paneTitleEntries) {
        const slot = Number(paneId)
        const leafId =
          rootlessLeafId ??
          resolveLeafIdForTitleFallback({
            layout,
            leafIds,
            ptyIds,
            liveSlotIds,
            liveSlotsAreDense,
            paneId: slot,
            title
          })
        // Live titles precede parked titles, including when the live title identifies a shell.
        if (leafId && !titlesByLeafId.has(leafId)) {
          titlesByLeafId.set(leafId, {
            title,
            runtimePaneId: slot >= FIRST_PANE_ID ? slot : undefined
          })
        }
      }
    } else {
      const leafId = resolveTitleDerivedTabLeafId(layout)
      if (leafId) {
        titlesByLeafId.set(leafId, { title: tab.title })
      }
    }

    for (const leafId of leafIds) {
      if (!isTerminalLeafId(leafId) || titlesByLeafId.has(leafId)) {
        continue
      }
      const paneKey = makePaneKey(tab.id, leafId)
      if (paneForegroundAgentByPaneKey[paneKey]) {
        titlesByLeafId.set(leafId, { title: '' })
      }
    }

    for (const [leafId, paneTitle] of titlesByLeafId) {
      const row = buildTitleDerivedAgentRow({
        tab,
        leafId,
        ...paneTitle,
        ownerAgentType: resolveTitleDerivedPaneOwner(tab, layout, leafId),
        paneForegroundAgentByPaneKey,
        now: args.now,
        runtimeAgentOrchestrationByPaneKey: args.runtimeAgentOrchestrationByPaneKey
      })
      if (row && !args.seenPaneKeys.has(row.paneKey)) {
        rows.push(row)
        args.seenPaneKeys.add(row.paneKey)
      }
    }
  }

  return rows
}

/** Build title-fallback rows while normalizing Pi-compatible names to their owner. */
function buildTitleDerivedAgentRow(args: {
  tab: TerminalTab
  leafId: string
  title: string
  runtimePaneId?: number
  ownerAgentType: AgentType | null
  paneForegroundAgentByPaneKey: Record<string, TitleDerivedPaneForeground>
  now: number
  runtimeAgentOrchestrationByPaneKey?: Record<string, AgentStatusOrchestrationContext>
}): DashboardAgentRow | null {
  // Launch identity normalizes compatible title frames; stricter per-pane ownership below decides identity within splits.
  const title = normalizeCompatibleAgentTitleForOwner(args.title, args.tab.launchAgent, {
    ownerIsLaunch: Boolean(args.tab.launchAgent)
  })
  const isClaudeAgentsTitle = isClaudeManagementTitle(title)
  // Claude management and Cursor’s status-less native titles still identify idle panes without claiming active work.
  const titleStatus = isClaudeAgentsTitle
    ? 'idle'
    : (detectAgentStatusFromTitle(title) ?? (isCursorAgentTitle(title) ? 'idle' : null))
  const label = isClaudeAgentsTitle ? 'Claude Code' : getAgentLabel(title)
  if (!isTerminalLeafId(args.leafId)) {
    return null
  }
  const paneKey = makePaneKey(args.tab.id, args.leafId)
  const orchestration = args.runtimeAgentOrchestrationByPaneKey?.[paneKey]
  // Status frames prove activity, not ownership; a title-derived identity also needs an agent label.
  const titleAgentType =
    !titleStatus || !label
      ? null
      : isClaudeAgentsTitle
        ? 'claude'
        : resolveTitleDerivedAgentType(title, label, args.ownerAgentType)
  const agentType = resolveTitleDerivedPaneAgent({
    title,
    titleShowsActivity: Boolean(titleStatus && label),
    titleAgentType,
    launchAgentType: args.ownerAgentType,
    foreground: args.paneForegroundAgentByPaneKey[paneKey]
  })
  if (!agentType) {
    return null
  }
  // Why: the title sets activity only; a plain title on a process-identified pane is idle.
  // Jcode's own tail outranks agent names its conversation title happens to mention.
  const status = jcodePaneTitleStatus(title, agentType) ?? titleStatus ?? 'idle'
  const rowLabel =
    agentType === titleAgentType &&
    label &&
    (agentType === 'unknown' || TITLE_AGENT_LABEL_TO_TYPE[label] === agentType)
      ? label
      : formatAgentTypeLabel(agentType)
  const rowState = titleStatusToRowState(status)
  const secondary =
    status === 'permission'
      ? translate('auto.components.sidebar.titleDerivedAgentRows.needsInput', 'Needs input')
      : status === 'working'
        ? translate('auto.components.sidebar.titleDerivedAgentRows.running', 'Running')
        : translate('auto.components.sidebar.titleDerivedAgentRows.idle', 'Idle')
  const entryState: AgentStatusState = rowState === 'waiting' ? 'waiting' : 'working'
  const entry: AgentStatusEntry = {
    paneKey,
    state: entryState,
    prompt: rowLabel,
    updatedAt: args.now,
    stateStartedAt: args.now,
    stateHistory: [],
    agentType,
    terminalTitle: title,
    lastAssistantMessage: secondary,
    ...(orchestration ? { orchestration } : {}),
    // Use deterministic clock revisions for rederived snapshots; title origin distinguishes synthetic working entries from idle rows.
    observation: {
      origin: 'title',
      authorityId: TITLE_DERIVED_AGENT_ROW_AUTHORITY_ID,
      incarnation: 0,
      revision: args.now,
      observedAt: args.now,
      kind: 'snapshot'
    }
  }
  return {
    paneKey,
    runtimePaneId: args.runtimePaneId,
    entry,
    tab: args.tab,
    agentType,
    rowSource: 'live',
    state: rowState,
    // Zero marks title-derived prompts; unread uses store turn records, and freshness-keyed dashboard buckets must not consume synthetic now stamps.
    startedAt: 0
  }
}

function resolveTitleDerivedPaneOwner(
  tab: TerminalTab,
  layout: TerminalLayoutSnapshot | undefined,
  leafId: string
): AgentType | null {
  // Tab-scoped launch ownership applies only to a single leaf; a split must not let one pane brand its sibling.
  if (!isTitleDerivedLaunchOwnerLeaf(layout, leafId)) {
    return null
  }
  return resolvePaneAgentOwner({ launchAgent: tab.launchAgent })
}

function isTitleDerivedLaunchOwnerLeaf(
  layout: TerminalLayoutSnapshot | undefined,
  leafId: string
): boolean {
  if (layout?.root?.type === 'leaf' && layout.root.leafId === leafId) {
    return true
  }
  const boundLeafIds = Object.keys(layout?.ptyIdsByLeafId ?? {}).filter(isTerminalLeafId)
  // Why: a rootless snapshot can bind split panes before the tree serializes;
  // launchAgent is tab-scoped and must not stamp a spinner-only sibling.
  if (!layout?.root && boundLeafIds.length > 1) {
    return false
  }
  // Why: tab-bar + creates the newest agent with a rootless snapshot until the
  // pane tree serializes; the unique bound/active leaf is still that tab's owner.
  return !layout?.root && resolveRootlessTerminalLayoutLeafId(layout ?? EMPTY_LAYOUT) === leafId
}

function resolveTitleDerivedTabLeafId(layout: TerminalLayoutSnapshot | undefined): string | null {
  const rootedLeafId = layout?.activeLeafId ?? collectRuntimePaneLeafIds(layout?.root ?? null)[0]
  if (rootedLeafId) {
    return rootedLeafId
  }
  return layout ? resolveRootlessTerminalLayoutLeafId(layout) : null
}

/** Normalize title agent identity to a compatible authoritative owner when supplied. */
export function resolveAgentTypeFromTerminalTitle(
  title: string | null | undefined,
  ownerAgentType?: AgentType | null,
  options?: CompatibleAgentOwnerOptions
): AgentType | null {
  if (!title) {
    return null
  }
  const normalizedTitle = normalizeCompatibleAgentTitleForOwner(title, ownerAgentType, options)
  const label = getAgentLabel(normalizedTitle)
  return label
    ? (resolveCompatibleAgentTypeForOwner(
        resolveTitleDerivedAgentType(normalizedTitle, label, ownerAgentType),
        ownerAgentType,
        options
      ) ?? null)
    : null
}

function titleStatusToRowState(
  status: 'working' | 'permission' | 'idle'
): AgentStatusState | 'idle' {
  if (status === 'permission') {
    return 'waiting'
  }
  if (status === 'working') {
    return 'working'
  }
  return 'idle'
}

/** Map negative parked slots by leaf traversal and live IDs by creation/PTY bindings; sorting both together misattributes sibling titles. */
function resolveLeafIdForTitleFallback(args: {
  layout: TerminalLayoutSnapshot | undefined
  leafIds: string[]
  ptyIds: string[]
  liveSlotIds: number[]
  liveSlotsAreDense: boolean
  paneId: number
  title: string
}): string | null {
  if (args.leafIds.length === 1) {
    return args.leafIds[0]
  }
  if (args.paneId < FIRST_PANE_ID) {
    // Parked slots are defined off the in-order leaf list, so invert that definition.
    return args.leafIds[-args.paneId - 1] ?? null
  }
  if (args.liveSlotsAreDense) {
    const creationOrderLeafId = resolveRuntimePaneTitleLeafIdFromRoot(
      args.layout?.root,
      String(args.paneId)
    )
    if (creationOrderLeafId) {
      return creationOrderLeafId
    }
  }

  // Sparse IDs after pane closure need durable PTY-to-leaf bindings rather than layout-position guesses.
  const ptyBoundLeafId = resolveRuntimePaneTitleLeafIdFromSparseSlots({
    layout: args.layout,
    paneId: args.paneId,
    liveSlotIds: args.liveSlotIds,
    ptyIds: args.ptyIds
  })
  if (ptyBoundLeafId) {
    return ptyBoundLeafId
  }

  const matchingTitleLeafIds = Object.entries(args.layout?.titlesByLeafId ?? {})
    .filter(([, title]) => title === args.title)
    .map(([leafId]) => leafId)
  if (matchingTitleLeafIds.length === 1) {
    return matchingTitleLeafIds[0]
  }

  // Fallback indexing uses only live slots; parked slots belong to a separate ID space.
  const paneIndex = args.liveSlotIds.indexOf(args.paneId)
  return paneIndex !== -1 ? (args.leafIds[paneIndex] ?? null) : null
}
