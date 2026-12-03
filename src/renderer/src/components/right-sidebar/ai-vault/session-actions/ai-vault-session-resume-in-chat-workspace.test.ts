import { beforeEach, expect, it, vi } from 'vitest'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { AiVaultSessionResumeTargetState } from './ai-vault-session-resume'

const PAIRED_HOST = toRuntimeExecutionHostId('paired-mac')
const FOLDER_KEY = folderWorkspaceKey('folder-a')

const { getStoreState } = vi.hoisted(() => ({ getStoreState: vi.fn() }))

vi.mock('@/store/index', () => ({ useAppStore: { getState: getStoreState } }))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => new Map()
}))
vi.mock('@/lib/agent-session/launch/routing/agent-launch-route-input', () => ({
  hostCapabilitiesFrom: (_statuses: unknown, hostId: string) =>
    hostId === PAIRED_HOST ? [STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY] : null
}))
vi.mock('@/lib/agent-session/launch/routing/agent-session-launch-plan', () => ({
  structuredAgentSessionLaunchFeasible: () => true
}))

const { resolveAiVaultHistoryRowResume } =
  await import('./ai-vault-session-resume-in-chat-workspace')

const localFolder = makeFolderWorkspace({
  id: 'folder-a',
  folderPath: '/local/a',
  executionHostId: 'local'
})
const pairedFolder = makeFolderWorkspace({
  id: 'folder-a',
  folderPath: '/remote/a',
  executionHostId: PAIRED_HOST
})

function piSession(executionHostId: ExecutionHostId): AiVaultSession {
  return {
    id: 'pi-1',
    executionHostId,
    agent: 'pi',
    sessionId: 'pi-1',
    title: '',
    cwd: '/remote/a',
    branch: null,
    model: null,
    filePath: '/remote/.pi/agent/sessions/a/pi-1.jsonl',
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-12-01T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

function resumeInChat(folderWorkspaces: AiVaultSessionResumeTargetState['folderWorkspaces']) {
  const targetState: AiVaultSessionResumeTargetState = {
    folderWorkspaces,
    projectGroups: [],
    repos: [],
    worktreesByRepo: {}
  }
  getStoreState.mockReturnValue({
    ...targetState,
    activeWorktreeId: FOLDER_KEY,
    activeWorkspaceExecutionHostId: PAIRED_HOST
  })
  return resolveAiVaultHistoryRowResume({
    session: piSession(PAIRED_HOST),
    worktreeInfo: null,
    activeWorktreeId: FOLDER_KEY,
    worktrees: [],
    repos: [],
    targetState,
    settings: undefined
  }).resumeInChat
}

beforeEach(() => {
  getStoreState.mockReset()
})

it('resolves the paired host folder path when a local folder shares its id', () => {
  expect(resumeInChat([localFolder, pairedFolder])).toEqual({
    available: true,
    workspaceId: FOLDER_KEY
  })
})

it('keeps single-folder catalogs resolving their only folder', () => {
  expect(resumeInChat([pairedFolder])).toEqual({ available: true, workspaceId: FOLDER_KEY })
})
