import { expect, it } from 'vitest'
import {
  LEAF_ID,
  makeAgentEntry,
  makeFolderWorkspace,
  makeRepo,
  makeTerminalTab
} from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import { makeProjectGroup } from '@/components/sidebar/workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { aiVaultSessionAt } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { createAiVaultSessionWorktreeResolver } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { aiVaultSessionOwnerWorkspaces } from '../session-list/ai-vault-session-worktree'
import type { OriginalPaneState } from './ai-vault-original-pane'
import {
  buildAiVaultOriginalPaneIndex,
  findExactAiVaultSessionPanesInIndex,
  findOriginalAiVaultSessionPaneInIndex
} from './ai-vault-original-pane-index'
import { createPaneAwareWorktreeResolver } from './ai-vault-pane-session-worktree'
import { resolveAiVaultHistorySessionResumeState } from './ai-vault-session-resume'

const cwd = 'D:/Files/test'
const title = 'Investigate workspace ownership in history'
const session: AiVaultSession = {
  ...aiVaultSessionAt(cwd),
  title,
  agent: 'codex',
  sessionId: 'abc',
  filePath: 'D:/sessions/abc.jsonl'
}
const noCwd = { ...session, cwd: null }
const a = makeFolderWorkspace({ id: 'A', name: 'A', folderPath: cwd })
const b = { ...a, id: 'B', name: 'B' }
const remote = { ...a, projectGroupId: 'remote' }
const providerSession = { key: 'session_id', id: 'abc' } as const
const live = makeAgentEntry('live', 'working', 1, {
  agentType: 'codex',
  worktreeId: 'folder:B',
  providerSession
})
const other = makeAgentEntry('other', 'working', 1, {
  agentType: 'codex',
  worktreeId: 'folder:A',
  providerSession
})
const sleeping = {
  paneKey: makePaneKey('sleep', LEAF_ID),
  worktreeId: 'folder:B',
  agent: 'codex',
  providerSession,
  prompt: '',
  state: 'done',
  capturedAt: 1,
  updatedAt: 1
} as const
const conversation = {
  paneKey: makePaneKey('conversation', LEAF_ID),
  worktreeId: 'folder:B',
  agent: 'codex',
  providerSession,
  executionHostId: 'local',
  connectionId: null
} as const
const layout = {
  root: { type: 'leaf', leafId: LEAF_ID },
  activeLeafId: LEAF_ID,
  expandedLeafId: null
} as const

function setup(
  folderWorkspaces = [a, b],
  entries = [live],
  panes: Partial<
    Pick<OriginalPaneState, 'agentConversationsByPaneKey' | 'sleepingAgentSessionsByPaneKey'>
  > = {},
  repos: Repo[] = []
) {
  const targetState = {
    folderWorkspaces,
    projectGroups: [
      { ...makeProjectGroup(), id: 'remote', executionHostId: 'ssh:server' as const }
    ],
    repos,
    worktreesByRepo: {}
  }
  const index = buildAiVaultOriginalPaneIndex({
    ...targetState,
    agentStatusByPaneKey: acceptedAgentStatuses(
      entries.map((entry) => [entry.paneKey, entry] as const)
    ),
    agentConversationsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    ...panes,
    tabsByWorktree: {
      'folder:A': [makeTerminalTab('other', 'folder:A', '')],
      'folder:B': ['live', 'sleep', 'conversation'].map((id) => makeTerminalTab(id, 'folder:B', ''))
    },
    terminalLayoutsByTabId: { live: layout, other: layout, sleep: layout, conversation: layout }
  })
  const worktrees = aiVaultSessionOwnerWorkspaces([], folderWorkspaces)
  const resolve = createPaneAwareWorktreeResolver({
    worktrees: [],
    repos,
    resumeTargetState: targetState,
    resolveSessionWorktree: createAiVaultSessionWorktreeResolver({ worktrees, repos })
  })
  const matches = (row: AiVaultSession) => findExactAiVaultSessionPanesInIndex(index, row)
  const owner = (row = session) => resolve(row, matches)
  return {
    index,
    matches,
    owner,
    resume: () =>
      resolveAiVaultHistorySessionResumeState({
        session,
        worktreeInfo: owner(),
        activeWorktreeId: null,
        worktrees,
        repos,
        targetState
      })
  }
}

it('uses the exact live owner in either equal-path catalog order', () => {
  expect(setup().owner()).toEqual({
    worktreeId: 'folder:B',
    status: 'active',
    label: 'B',
    path: cwd
  })
  expect(setup([b, a]).owner(noCwd)?.worktreeId).toBe('folder:B')
})

it('retains the verified conversation host', () => {
  const state = setup([a, b], [], {
    agentConversationsByPaneKey: { [conversation.paneKey]: conversation }
  })
  expect(state.matches(session)).toEqual([{ worktreeId: 'folder:B', hostId: 'local' }])
  expect(state.owner()?.worktreeId).toBe('folder:B')
})

it('counts live and sleeping panes in the same workspace once', () => {
  const panes = { sleepingAgentSessionsByPaneKey: { [sleeping.paneKey]: sleeping } }
  expect(setup([a, b], [], panes).owner()?.worktreeId).toBe('folder:B')
  expect(setup([a, b], [live], panes).matches(session)).toEqual([
    { worktreeId: 'folder:B', hostId: null }
  ])
})

it('keeps prompt prefixes as navigation hints only', () => {
  const state = setup([a, b], [{ ...live, providerSession: undefined, prompt: `${title} today` }])
  expect(findOriginalAiVaultSessionPaneInIndex(state.index, session)?.worktreeId).toBe('folder:B')
  expect(state.matches(session)).toEqual([])
  expect(state.owner()?.worktreeId).toBe('folder:A')
})

it('defers to recorded ownership even when archived', () => {
  const row = { ...noCwd, structuredSession: { sessionId: 'native', workspaceId: 'folder:A' } }
  expect(setup([b, a]).owner(row)?.worktreeId).toBe('folder:A')
  expect(setup([{ ...a, isArchived: true }, b]).owner(row)).toBeNull()
})

it('rejects remote live and sleeping panes even when the catalog ID is local', () => {
  expect(setup([b, a], [{ ...other, connectionId: 'server' }]).owner(noCwd)).toBeNull()
  expect(
    setup([a, b], [], {
      sleepingAgentSessionsByPaneKey: {
        [sleeping.paneKey]: { ...sleeping, connectionId: 'server' }
      }
    }).owner(noCwd)
  ).toBeNull()
})

it('keeps separate host evidence for panes with the same bare ID', () => {
  const state = setup([a, b], [{ ...live, connectionId: 'server' }], {
    agentConversationsByPaneKey: { [conversation.paneKey]: conversation }
  })
  expect(state.matches(session)).toEqual([
    { worktreeId: 'folder:B', hostId: 'ssh:server' },
    { worktreeId: 'folder:B', hostId: 'local' }
  ])
  expect(state.owner()?.worktreeId).toBe('folder:B')
})

it('filters inherited project hosts before checking uniqueness', () => {
  expect(setup([remote, b], [other]).owner(noCwd)).toBeNull()
  expect(setup([remote, b], [other, live]).owner()?.worktreeId).toBe('folder:B')
})

it('keeps local cwd resume available when a duplicate ID resolves remote first', () => {
  const state = setup([b, remote, a], [other])
  expect(state.owner(noCwd)).toBeNull()
  expect(state.resume()).toEqual({
    blocked: false,
    worktreeId: 'folder:B',
    usesSessionWorktree: true
  })
})

it('rejects duplicate IDs even when one row is archived', () => {
  expect(setup([a, a], [other]).owner(noCwd)).toBeNull()
  expect(setup([a, { ...a, isArchived: true }], [other]).owner(noCwd)).toBeNull()
})

it('declines competing owners and stale, archived or relative targets', () => {
  expect(setup([a, b], [live, other]).owner(noCwd)).toBeNull()
  expect(setup([a, { ...b, isArchived: true }]).owner()?.worktreeId).toBe('folder:A')
  expect(setup([a, { ...b, folderPath: 'relative' }]).owner(noCwd)).toBeNull()
  expect(
    setup([a, b], [{ ...live, paneKey: makePaneKey('gone', LEAF_ID) }]).owner(noCwd)
  ).toBeNull()
})

it('excludes an unresolved mixed-host folder from otherwise unique ownership', () => {
  const repo = { ...makeRepo(), projectGroupId: a.projectGroupId }
  const state = setup([a, { ...b, executionHostId: 'local' }], [other, live], {}, [
    repo,
    { ...repo, id: 'second', connectionId: 'server' }
  ])
  expect(state.owner(noCwd)?.worktreeId).toBe('folder:B')
})
