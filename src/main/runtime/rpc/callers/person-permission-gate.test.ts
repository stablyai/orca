import { beforeEach, expect, it, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationLaunchSetup } from '#shared/automations/launch/automation-launch-types'
import { launchAutomationChatAgent } from '../../../automations/launch/automation-chat-agent-launch'
import { createAutomationLaunchGate } from '../../../automations/launch/automation-launch-gate'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { AGENT_LAUNCH_METHODS } from '../methods/agent-launch/agent-launch'
import { AUTOMATION_METHODS } from '../methods/automations/automations'
import { AGENT_SESSION_METHODS } from '../methods/terminal/agent-session'
import { CLIENT_UI_METHODS } from '../methods/client-state/client-ui'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../methods/structured-sessions/structured-agent-session'
import { FOLDER_WORKSPACE_METHODS } from '../methods/workspaces/folder-workspace'
import { WORKTREE_METHODS } from '../methods/workspaces/worktree'

let saved: AutomationLaunchSetup
const start = vi.fn(() => {
  throw new Error('started')
})

/** The first host effect of every call here is `start`. */
function makeRuntime(): OrcaRuntimeService {
  const unrouted = async () => ({ handled: false })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these calls read only the fields below before they start anything.
  return {
    createFolderWorkspace: start,
    parts: {
      catalog: {
        resolveManagedTerminalWorkspaceTarget: async () => ({
          scope: {},
          managedWorktree: { hostId: 'local' }
        }),
        showTerminalWorkspaceLaunchScope: start
      },
      tabs: { callerTabLists: { holderOf: async () => undefined } },
      browser: {
        browserRpcRouting: { routeToClientPages: unrouted, routeToDesktopBridge: unrouted }
      },
      commands: {
        automations: {
          show: () => ({ id: 'a1', agentId: 'claude', ...saved }),
          ownerPrecondition: () => null,
          create: start,
          update: start
        },
        clientSettings: { mutateAgentLaunch: start, update: start }
      },
      host: {
        getRuntimeId: () => 'test-runtime',
        requireStore: () => ({ getSettings: () => ({}) }),
        openedAgentSessionRecordStore: start,
        openAgentSessionRecordStore: () => Promise.reject(new Error('no records'))
      },
      layout: { answerLayoutWrite: (run: () => unknown) => run() },
      launches: { createAgentSession: start, ensureAgentSession: start },
      workspaceCreation: { dedupeWorktreeCreate: start }
    }
  } as unknown as OrcaRuntimeService
}

async function call(method: string, params: object, caller: 'local-cli' | 'desktop' = 'local-cli') {
  const dispatcher = new RpcDispatcher({
    runtime: makeRuntime(),
    methods: [
      ...AGENT_LAUNCH_METHODS,
      ...AGENT_SESSION_METHODS,
      ...AUTOMATION_METHODS,
      ...CLIENT_UI_METHODS,
      ...FOLDER_WORKSPACE_METHODS,
      ...STRUCTURED_AGENT_SESSION_METHODS,
      ...WORKTREE_METHODS
    ]
  })
  const response = await dispatcher.dispatch(
    { id: 'r1', authToken: 't', method, params },
    { caller: { kind: caller } }
  )
  return response.ok ? 'ok' : response.error.message
}

const REFUSED = /^Only a person using Orca desktop or mobile can /
const FULL = { permissionMode: 'full-access' }
const BYPASS = '--dangerously-skip-permissions'
const operationId = `1798000000000-${'0'.repeat(32)}`
const launch = { agent: 'claude', target: { kind: 'existing', worktree: 'id:w1' } }
const worktree = { repo: 'id:r1', name: 'probe', startupAgent: 'claude' }
const folder = { projectGroupId: 'g1', name: 'probe', startupAgent: 'claude' }
const session = { clientOperationId: operationId, worktree: 'id:w1', agent: 'claude' }
const resume = {
  kind: 'explicit',
  worktree: 'id:w1',
  agent: 'claude',
  providerSession: { key: 'session_id', id: 's1' }
}
const automation = {
  name: 'Probe',
  prompt: 'Check',
  agentId: 'claude',
  workspaceMode: 'existing',
  rrule: 'FREQ=DAILY',
  dtstart: 1
}
const inNewWorktree = (create: object) => ({
  agent: 'claude',
  target: { kind: 'create-worktree', create: { repo: 'id:r1', clientMutationId: 'm1', ...create } }
})
const edit = (updates: object) => ({ id: 'a1', updates })

beforeEach(() => {
  start.mockClear()
  saved = {}
})

it('starts an agent with a chosen permission or arguments only for a person', async () => {
  const chosen: [string, object][] = [
    ['agent.launch', { ...launch, chatOptions: FULL }],
    ['agent.launch', { ...launch, sessionOptions: { mode: 'full-access' } }],
    ['agent.launch', { ...launch, agentArgs: BYPASS }],
    ['agent.launch', inNewWorktree({ startupSessionOptions: FULL })],
    ['agent.launch', inNewWorktree({ startupAgentArgs: BYPASS })],
    ['agent.launchReplay', { ...launch, operationId, chatOptions: FULL }],
    ['terminal.createAgentSession', { ...session, sessionOptions: FULL }],
    ['terminal.ensureAgentSession', { ...resume, launchPreferences: { mode: 'full-access' } }],
    ['worktree.create', { ...worktree, startupLaunchPreferences: { mode: 'full-access' } }],
    ['folderWorkspace.create', { ...folder, startupSessionOptions: FULL }]
  ]
  for (const [method, params] of chosen) {
    expect(await call(method, params), JSON.stringify(params)).toMatch(REFUSED)
  }
  expect(start).not.toHaveBeenCalled()
  expect(await call('agent.launch', { ...launch, chatOptions: FULL }, 'desktop')).toBe('started')
  // What programs send today, and Ask, still starts.
  expect(await call('agent.launch', { ...launch, sessionOptions: { model: 'opus' } })).toBe(
    'started'
  )
  expect(await call('agent.launch', { ...launch, chatOptions: { permissionMode: 'ask' } })).toBe(
    'started'
  )
  expect(await call('terminal.ensureAgentSession', resume)).toBe('started')
  expect(await call('worktree.create', worktree)).toBe('started')
  expect(await call('folderWorkspace.create', folder)).toBe('started')
})

it("changes an automation's permission or arguments only for a person", async () => {
  for (const launchSetupPatch of [
    { choices: FULL },
    { choices: { options: { mode: 'full-access' } } },
    { copy: { surface: 'chat', launchPreferences: FULL } },
    { arguments: { kind: 'value', value: BYPASS } },
    { sources: { arguments: { kind: 'value', value: BYPASS } } }
  ]) {
    expect(await call('automation.create', { ...automation, launchSetupPatch })).toMatch(REFUSED)
    expect(await call('automation.update', edit({ launchSetupPatch }))).toMatch(REFUSED)
  }
  // Clearing a saved Ask, or dropping it by changing the agent, would fall back to Settings.
  saved = { launchPreferences: { permissionMode: 'ask' } }
  for (const updates of [
    { launchSetupPatch: { choices: { permissionMode: 'default' } } },
    { launchSetupPatch: { sources: { retiredChoices: ['permissionMode'] } } },
    { agentId: 'codex' }
  ]) {
    expect(await call('automation.update', edit(updates))).toMatch(REFUSED)
  }
  saved = { agentArgs: null }
  expect(await call('automation.update', edit({ agentId: 'codex' }))).toMatch(REFUSED)
  expect(start).not.toHaveBeenCalled()
  expect(
    await call('automation.update', edit({ launchSetupPatch: { choices: FULL } }), 'desktop')
  ).toBe('started')
  // The CLI's create and edits, also of an automation a person gave Full access.
  const terminal = { launchSetupPatch: { surface: 'terminal' } }
  expect(await call('automation.create', { ...automation, ...terminal })).toBe('started')
  saved = { launchPreferences: { permissionMode: 'full-access' } }
  for (const updates of [{ prompt: 'Again' }, { extraAgentArgs: '--model opus' }, terminal]) {
    expect(await call('automation.update', edit(updates))).toBe('started')
  }
})

it('raises the default permission or starts a chat above it only for a person', async () => {
  const chosen: [string, object][] = [
    ['settings.mutateAgentLaunch', { type: 'permission', choice: 'full-access' }],
    ['settings.mutateAgentLaunch', { type: 'arguments', agent: 'claude', value: BYPASS }],
    ['settings.update', { nativeChatPermissionMode: 'full-access' }],
    ['settings.update', { agentDefaultArgs: { claude: BYPASS } }],
    [
      'agentSession.create',
      {
        worktree: 'id:w1',
        agent: 'claude',
        options: FULL,
        envelope: {
          sessionId: '00000000-0000-4000-8000-000000000001',
          clientOperationId: operationId,
          expectedRuntimeFence: null,
          payloadFingerprint: '0'.repeat(64)
        }
      }
    ]
  ]
  for (const [method, params] of chosen) {
    expect(await call(method, params), JSON.stringify(params)).toMatch(REFUSED)
    expect(await call(method, params, 'desktop'), method).not.toMatch(REFUSED)
  }
  const availability = { type: 'availability', agent: 'claude', enabled: true }
  expect(await call('settings.mutateAgentLaunch', availability)).toBe('started')
})

it('leaves the saved permission of an automation run to the run', async () => {
  const saved: Automation = {
    ...automation,
    id: 'a1',
    agentId: 'claude',
    precheck: null,
    projectId: 'r1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    enabled: true,
    nextRunAt: 1,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 15,
    createdAt: 1,
    updatedAt: 1,
    surface: 'chat',
    launchPreferences: { permissionMode: 'full-access' }
  }
  const launched = launchAutomationChatAgent(makeRuntime(), {
    automation: saved,
    run: { id: 'run-1', title: 'Probe', scheduledFor: 1, createdAt: 1_798_000_000_000 },
    target: {
      ok: true,
      cwd: '/repo',
      repo: { id: 'r1', path: '/repo', displayName: 'r1', badgeColor: '#fff', addedAt: 1 }
    },
    runs: [],
    gate: createAutomationLaunchGate(() => true)
  })
  await expect(launched).rejects.toThrow("could not confirm this run's prompt")
  // The run reached its launch, which only a check below the RPC methods would stop.
  expect(start).toHaveBeenCalledTimes(1)
})
