import { useAppStore } from '@/store'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { SessionEditedFileRecord } from '@/store/slices/agent-status/structured-sessions/structured-chat-edited-files'
import * as agentExpansion from './worktree-card-agents-expansion-state'
import {
  CHILD_GIT_STATUS,
  CHILD_SESSIONS,
  CLEAN_SESSIONS,
  DAY_MS,
  HOUR_MS,
  HOVER_PREVIEW_FILES,
  MAIN_GIT_STATUS,
  MAIN_SESSIONS,
  MINUTE_MS,
  type MockSessionSpec
} from './session-uncommitted-changes.mocks'

export { HOVER_PREVIEW_FILES }

const NOW = Date.now()

export const MOCK_REPO: Repo = {
  id: 'repo-platform',
  path: '/workspace/demo-platform',
  displayName: 'demo-platform',
  badgeColor: '#737373',
  addedAt: 1
}

function makeWorktree(
  id: string,
  displayName: string,
  branch: string,
  path: string,
  sortOrder: number,
  lastActivityAt: number,
  isMainWorktree = false
): Worktree {
  return {
    id,
    repoId: MOCK_REPO.id,
    path,
    displayName,
    branch,
    head: 'f2a8c91',
    isBare: false,
    isMainWorktree,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder,
    lastActivityAt
  }
}

export const MAIN_WORKTREE = makeWorktree(
  'wt-main',
  'main',
  'main',
  '/workspace/demo-platform',
  0,
  NOW - MINUTE_MS,
  true
)
export const CHILD_WORKTREE = makeWorktree(
  'wt-permission',
  'fix-permission-system',
  'fix/permission-system',
  '/workspace/demo-platform/.worktrees/fix-permission-system',
  1,
  NOW - DAY_MS
)
export const CLEAN_WORKTREE = makeWorktree(
  'wt-docs',
  'update-api-docs',
  'docs/update-api-docs',
  '/workspace/demo-platform/.worktrees/update-api-docs',
  2,
  NOW - 3 * HOUR_MS
)

export function seedUncommittedSessionScenario({
  mainDirty = true,
  childDirty = true,
  expandMain = true
}: {
  mainDirty?: boolean
  childDirty?: boolean
  expandMain?: boolean
}): void {
  agentExpansion.clearWorktreeAgentExpansionStateForTests()

  const unifiedTabsByWorktree: Record<string, Tab[]> = {}
  const agentStatusEntries: [string, AgentStatusEntry][] = []
  const acknowledged: Record<string, number> = {}
  const editedFilesByPaneKey: Record<string, SessionEditedFileRecord[]> = {}
  const cleanedByPaneKey: Record<string, Record<string, number>> = {}

  const addSessions = (worktreeId: string, sessions: readonly MockSessionSpec[]): void => {
    unifiedTabsByWorktree[worktreeId] = sessions.map((session, i) => {
      const paneKey = chatPaneKey(session.id)
      const at = NOW - session.ageMs
      agentStatusEntries.push([
        paneKey,
        {
          state: session.state ?? 'done',
          prompt: session.title,
          lastAssistantMessage: session.reply,
          ...(session.toolName ? { toolName: session.toolName, toolInput: session.toolInput } : {}),
          updatedAt: at,
          stateStartedAt: at,
          agentType: session.agent,
          paneKey,
          tabId: `tab-${session.id}`,
          worktreeId,
          stateHistory: [],
          terminalTitle: session.title,
          terminalResumeEligible: false,
          structuredHostOwned: true
        }
      ])
      acknowledged[paneKey] = at
      if (session.edited?.length) {
        editedFilesByPaneKey[paneKey] = session.edited.map((path) => ({
          path,
          editedAt: at,
          seenAtLocal: at
        }))
      }
      if (session.cleaned?.length) {
        cleanedByPaneKey[paneKey] = Object.fromEntries(session.cleaned.map((path) => [path, at]))
      }
      return {
        id: `tab-${session.id}`,
        entityId: session.id,
        groupId: `group-${worktreeId}`,
        worktreeId,
        contentType: 'agent-session',
        agentSessionAgent: session.agent,
        label: session.title,
        customLabel: null,
        color: null,
        sortOrder: i,
        createdAt: at,
        lastFocusedAt: at
      }
    })
  }

  addSessions(MAIN_WORKTREE.id, MAIN_SESSIONS)
  addSessions(CHILD_WORKTREE.id, CHILD_SESSIONS)
  addSessions(CLEAN_WORKTREE.id, CLEAN_SESSIONS)

  useAppStore.setState((state) => ({
    repos: [MOCK_REPO],
    worktreesByRepo: { [MOCK_REPO.id]: [MAIN_WORKTREE, CHILD_WORKTREE, CLEAN_WORKTREE] },
    activeRepoId: MOCK_REPO.id,
    activeWorktreeId: MAIN_WORKTREE.id,
    settings: state.settings
      ? {
          ...state.settings,
          experimentalNewWorktreeCardStyle: true,
          experimentalWorktreeCardV2: true,
          agentActivityDisplayMode: 'compact'
        }
      : state.settings,
    worktreeCardProperties: ['status', 'inline-agents'],
    unifiedTabsByWorktree,
    agentStatusByPaneKey: state.agentStatusByPaneKey.replace(agentStatusEntries),
    acknowledgedAgentsByPaneKey: acknowledged,
    structuredChatEditedFilesByPaneKey: editedFilesByPaneKey,
    sessionCleanedEditAtByPaneKey: cleanedByPaneKey,
    gitStatusByWorktree: {
      [MAIN_WORKTREE.id]: mainDirty ? MAIN_GIT_STATUS : [],
      [CHILD_WORKTREE.id]: childDirty ? CHILD_GIT_STATUS : [],
      [CLEAN_WORKTREE.id]: []
    },
    agentStatusEpoch: state.agentStatusEpoch + 1
  }))

  if (expandMain) {
    agentExpansion.expandWorktreeAgentList(MAIN_WORKTREE.id, undefined)
  }
}
