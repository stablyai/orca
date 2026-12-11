import { beforeEach, expect, it, vi } from 'vitest'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_QODER_RESUME_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '../../../../../../shared/workspace/identity/person-workspace-key'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  compatibilityEntry,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { AiVaultSessionResumeTargetState } from './ai-vault-session-resume'

const PAIRED_HOST = toRuntimeExecutionHostId('paired-mac')
const FOLDER_KEY = folderWorkspaceKey('folder-a')
const TEAMMATE_PERSON_KEY = personWorkspaceKey({
  folderWorkspaceId: 'folder-a',
  botId: 'bot-1',
  accountId: 'acct-mate'
})
const TEAMMATE_VIEW_OWNER = teammateViewOwner(TEAMMATE_PERSON_KEY)
const TEAMMATE_VIEW_HOST = teammateViewHostId(TEAMMATE_PERSON_KEY)

const { getStoreState, runtimeStatuses, launchFeasible, awaitHostAnswer, hostCapabilities } =
  vi.hoisted(() => {
    const currentCapabilities: string[] = []
    return {
      getStoreState: vi.fn(),
      runtimeStatuses: new Map<string, { status: object | null }>(),
      launchFeasible: vi.fn(() => true),
      awaitHostAnswer: vi.fn(() => Promise.resolve()),
      hostCapabilities: {
        current: currentCapabilities
      }
    }
  })

vi.mock('@/store/index', () => ({ useAppStore: { getState: getStoreState } }))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => runtimeStatuses,
  readRuntimeHostStatusEntry: (environmentId: string) =>
    runtimeHostStatusEntry(runtimeStatuses, environmentId)
}))
vi.mock('@/lib/agent-session/launch/routing/agent-launch-route-input', () => ({
  hostCapabilitiesFrom: (_statuses: unknown, hostId: string) =>
    hostId === PAIRED_HOST || hostId === TEAMMATE_VIEW_HOST ? hostCapabilities.current : null,
  worktreeLaunchWorkspace: (worktreeId: string) => ({ kind: 'folder', worktreeId })
}))
vi.mock('@/lib/agent-session/launch/routing/agent-session-launch-plan', () => ({
  structuredAgentSessionLaunchFeasible: launchFeasible,
  awaitStructuredRouteHostAnswer: awaitHostAnswer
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

function sessionFor(
  agent: AiVaultSession['agent'],
  executionHostId: ExecutionHostId
): AiVaultSession {
  return {
    id: `${agent}-1`,
    executionHostId,
    agent,
    sessionId: `${agent}-1`,
    title: '',
    cwd: '/remote/a',
    branch: null,
    model: null,
    filePath: `/remote/.${agent}/sessions/a/${agent}-1.jsonl`,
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

function resumeInChat(
  folderWorkspaces: AiVaultSessionResumeTargetState['folderWorkspaces'],
  agent: AiVaultSession['agent'] = 'pi'
) {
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
    session: sessionFor(agent, PAIRED_HOST),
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
  runtimeStatuses.clear()
  runtimeCompatibilityChecks.clear()
  launchFeasible.mockReturnValue(true)
  awaitHostAnswer.mockClear()
  hostCapabilities.current = [STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY]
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

it('waits for the paired host while it has not yet listed the agent', () => {
  launchFeasible.mockReturnValue(false)
  runtimeStatuses.set('paired-mac', { status: {} })
  const eligibility = resumeInChat([pairedFolder])
  expect(eligibility).toMatchObject({ available: false, reason: 'workspace' })
  const answer = Promise.resolve()
  awaitHostAnswer.mockReturnValue(answer)
  expect(eligibility.available ? null : eligibility.waitForHost?.()).toBe(answer)
})

it('does not wait for a paired host that is offline', () => {
  launchFeasible.mockReturnValue(false)
  const eligibility = resumeInChat([pairedFolder])
  expect(eligibility.available ? undefined : eligibility.waitForHost?.()).toBeNull()
  expect(awaitHostAnswer).not.toHaveBeenCalled()
})

it('refuses Copilot resume on a v1.4.287 host while keeping Claude and Codex available', () => {
  hostCapabilities.current = [STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY]
  expect(resumeInChat([pairedFolder], 'copilot')).toEqual({
    available: false,
    reason: 'workspace'
  })
  expect(resumeInChat([pairedFolder], 'claude')).toEqual({
    available: true,
    workspaceId: FOLDER_KEY
  })
  expect(resumeInChat([pairedFolder], 'codex')).toEqual({
    available: true,
    workspaceId: FOLDER_KEY
  })

  hostCapabilities.current = [
    STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY
  ]
  expect(resumeInChat([pairedFolder], 'copilot')).toEqual({
    available: true,
    workspaceId: FOLDER_KEY
  })
})

it('refuses Qoder resume until the host advertises qoder-resume', () => {
  hostCapabilities.current = [STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY]
  expect(resumeInChat([pairedFolder], 'qoder')).toEqual({ available: false, reason: 'workspace' })
  expect(resumeInChat([pairedFolder], 'claude')).toEqual({
    available: true,
    workspaceId: FOLDER_KEY
  })

  hostCapabilities.current = [
    STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_QODER_RESUME_RUNTIME_CAPABILITY
  ]
  expect(resumeInChat([pairedFolder], 'qoder')).toEqual({
    available: true,
    workspaceId: FOLDER_KEY
  })
})

it('waits for a live teammate-view host whose status resolves via readRuntimeHostStatusEntry', () => {
  launchFeasible.mockReturnValue(false)
  runtimeCompatibilityChecks.set(
    TEAMMATE_VIEW_OWNER,
    compatibilityEntry({
      runtimeId: 'teammate-runtime',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    })
  )
  const teammateFolder = makeFolderWorkspace({
    id: 'folder-a',
    folderPath: '/remote/a',
    executionHostId: TEAMMATE_VIEW_HOST
  })
  const targetState: AiVaultSessionResumeTargetState = {
    folderWorkspaces: [teammateFolder],
    projectGroups: [],
    repos: [],
    worktreesByRepo: {}
  }
  getStoreState.mockReturnValue({
    ...targetState,
    activeWorktreeId: FOLDER_KEY,
    activeWorkspaceExecutionHostId: TEAMMATE_VIEW_HOST
  })
  const eligibility = resolveAiVaultHistoryRowResume({
    session: sessionFor('pi', TEAMMATE_VIEW_HOST),
    worktreeInfo: null,
    activeWorktreeId: FOLDER_KEY,
    worktrees: [],
    repos: [],
    targetState,
    settings: undefined
  }).resumeInChat
  expect(eligibility).toMatchObject({ available: false, reason: 'workspace' })
  const answer = Promise.resolve()
  awaitHostAnswer.mockReturnValue(answer)
  expect(eligibility.available ? null : eligibility.waitForHost?.()).toBe(answer)
})
