import type { AppState } from '../../types'
import { detectAgentStatusFromTitle } from '../../../../../shared/agent-status/title/agent-title-status'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import { getWorktreeIdsWithLiveAgent } from '@/lib/workspace/activity/worktree-activity-state'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'

const RECENT_VISIBLE_CONTEXT_MS = 24 * 60 * 60 * 1000
const VIEWED_FROM_CLEANUP_MS = 2 * 60 * 60 * 1000
const SHELL_PROCESS_NAMES = new Set([
  'bash',
  'cmd',
  'fish',
  'nu',
  'powershell',
  'pwsh',
  'sh',
  'zsh'
])
const AGENT_PROCESS_NAMES = new Set([
  'aider',
  'amp',
  'agy',
  'claude',
  'claude-code',
  'codex',
  'crush',
  'droid',
  'gemini',
  'gemini-cli',
  'goose',
  'opencode'
])

export function shouldPreserveCleanupInspection(
  candidate: WorkspaceCleanupCandidate,
  state: AppState
): boolean {
  const viewed =
    state.workspaceCleanupViewedCandidates?.[getWorkspaceCleanupCandidateIdentity(candidate)]
  if (!viewed || viewed.fingerprint !== candidate.fingerprint) {
    return false
  }
  return Date.now() - viewed.viewedAt <= VIEWED_FROM_CLEANUP_MS
}

export function getInitialWorkspaceCleanupGitDeferrals(state: AppState): string[] {
  const ids = new Set<string>()
  if (state.activeWorktreeId) {
    ids.add(state.activeWorktreeId)
  }

  for (const file of state.openFiles) {
    if (file.isDirty || state.editorDrafts[file.id] !== undefined) {
      ids.add(file.worktreeId)
    }
  }

  const openEditorWorktreeIds = new Set(state.openFiles.map((file) => file.worktreeId))
  // A working-title agent needs a live PTY, so the PTY check below already covers it.
  for (const worktreeId of getWorkspaceCleanupLiveAgentSessionWorktreeIds(state)) {
    ids.add(worktreeId)
  }
  for (const [worktreeId, tabs] of Object.entries(state.tabsByWorktree)) {
    if (
      tabs.some((tab) => {
        const livePtyIds = state.ptyIdsByTabId[tab.id]
        return livePtyIds === undefined ? Boolean(tab.ptyId) : livePtyIds.length > 0
      })
    ) {
      ids.add(worktreeId)
    }
  }

  for (const worktreeId of new Set([
    ...openEditorWorktreeIds,
    ...Object.keys(state.browserTabsByWorktree)
  ])) {
    const hasVisibleContext =
      openEditorWorktreeIds.has(worktreeId) ||
      (state.browserTabsByWorktree[worktreeId]?.length ?? 0) > 0
    // Why: enrichment state may be a plain snapshot without slice methods.
    const lastVisitedAt =
      getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, {
        id: worktreeId,
        hostId: state.getKnownWorktreeById?.(worktreeId)?.hostId
      }) ?? 0
    if (
      hasVisibleContext &&
      lastVisitedAt > 0 &&
      Date.now() - lastVisitedAt <= RECENT_VISIBLE_CONTEXT_MS
    ) {
      ids.add(worktreeId)
    }
  }

  // Why: these rows must stay visible, but they already need user attention.
  // Defer expensive git reads until a focused refresh/remove preflight.
  return [...ids]
}

/** Workspaces with a live agent session, attributed like the sidebar so structured chats count too. */
export function getWorkspaceCleanupLiveAgentSessionWorktreeIds(state: AppState): Set<string> {
  return getWorktreeIdsWithLiveAgent(
    state.agentStatusByPaneKey,
    state.tabsByWorktree,
    Date.now(),
    state.ptyIdsByTabId
  )
}

export type ProbeTerminalLivenessTab = {
  id: string
  title: string
  ptyIds?: readonly string[]
}

export async function probeTerminalLiveness(
  state: AppState,
  tabs: readonly ProbeTerminalLivenessTab[],
  candidateHostId?: ExecutionHostId
): Promise<'idle' | 'running' | 'unknown'> {
  const ptyChecks = tabs.flatMap((tab) =>
    (tab.ptyIds ?? state.ptyIdsByTabId[tab.id] ?? []).map((ptyId) => ({ tab, ptyId }))
  )
  if (ptyChecks.length === 0) {
    return 'idle'
  }

  let hasUnprobeableRemotePty = false
  const localChecks: { tab: ProbeTerminalLivenessTab; ptyId: string }[] = []
  for (const check of ptyChecks) {
    // Desktop main and web preload return (false, null) for non-local PTYs; never read that as idle.
    if (!canInspectPtyLocally(check.ptyId, candidateHostId)) {
      hasUnprobeableRemotePty = true
      continue
    }
    localChecks.push(check)
  }

  if (localChecks.length === 0) {
    return hasUnprobeableRemotePty ? 'unknown' : 'idle'
  }

  const results = await Promise.all(
    localChecks.map(async ({ tab, ptyId }): Promise<'idle' | 'running' | 'unknown'> => {
      try {
        const [hasChildProcesses, foregroundProcess] = await Promise.all([
          window.api.pty.hasChildProcesses(ptyId),
          window.api.pty.getForegroundProcess(ptyId)
        ])
        const processName = normalizeProcessName(foregroundProcess)
        if (!hasChildProcesses && (!processName || SHELL_PROCESS_NAMES.has(processName))) {
          return 'idle'
        }
        if (
          processName &&
          AGENT_PROCESS_NAMES.has(processName) &&
          hasIdleAgentTitleForPty(state, tab, ptyId)
        ) {
          return 'idle'
        }
        return 'running'
      } catch {
        return 'unknown'
      }
    })
  )

  if (results.includes('running')) {
    return 'running'
  }
  return hasUnprobeableRemotePty || results.includes('unknown') ? 'unknown' : 'idle'
}

function canInspectPtyLocally(
  ptyId: string,
  candidateHostId: ExecutionHostId | undefined
): boolean {
  if (isPairedWebClientWindow()) {
    return false
  }
  if (candidateHostId && candidateHostId !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  return getPtyExecutionHost(ptyId) === null
}

function hasIdleAgentTitleForPty(
  state: AppState,
  tab: { id: string; title: string },
  ptyId: string
): boolean {
  const paneTitles = state.runtimePaneTitlesByTabId[tab.id] ?? {}
  const layoutPtyIds = state.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId ?? {}
  const matchingTitles = Object.entries(layoutPtyIds)
    .filter(([, leafPtyId]) => leafPtyId === ptyId)
    .map(([leafId]) => paneTitles[leafId.replace(/^pane:/, '')])
    .filter((title): title is string => typeof title === 'string')

  if (matchingTitles.length > 0) {
    return matchingTitles.some(isIdleAgentTitle)
  }

  // Why: without a pane->PTY binding, a tab-level idle title is safe evidence
  // only when this tab has a single live PTY. Multi-pane tabs stay protected.
  const tabPtyIds = state.ptyIdsByTabId[tab.id] ?? []
  if (tabPtyIds.length !== 1) {
    return false
  }

  const titles = Object.keys(paneTitles).length > 0 ? Object.values(paneTitles) : [tab.title]
  return titles.some(isIdleAgentTitle)
}

function isIdleAgentTitle(title: string): boolean {
  return detectAgentStatusFromTitle(title) === 'idle'
}

function normalizeProcessName(value: string | null): string | null {
  if (!value) {
    return null
  }
  const normalizedPath = value.replace(/\\/g, '/')
  const name = normalizedPath.slice(normalizedPath.lastIndexOf('/') + 1).toLowerCase()
  // Why: Windows reports `claude.exe`/`cmd.exe`; the name sets hold bare names.
  return name.replace(/\.exe$/, '')
}
