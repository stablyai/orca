// Real stdio fake `muse serve` NDJSON process harness for wire-boundary tests.

import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import { agentJournalTurnBody } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionTransition } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import type { StructuredAgentSessionLifecycleEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { MspConnection } from './msp-connection'
import { FAKE_MUSE_SERVER_SCRIPT } from './fake-muse-msp-server'
import type { MuseMspResolvedLaunch } from './msp-launch'
import type { MuseMspSessionDeps } from './msp-session'
import { MuseMspSessionAdapter } from './msp-session-adapter'

export { FAKE_MUSE_SERVER_SCRIPT }

export function createFakeMuseHarness(
  scenario:
    | 'core'
    | 'questions'
    | 'approvals'
    | 'subagents'
    | 'controls'
    | 'refuses-mode-changes'
    | `resumed-${string}`,
  overrides: Partial<MuseMspResolvedLaunch> = {},
  openConnection?: MuseMspSessionDeps['openConnection']
) {
  const transitions: StructuredAgentSessionTransition[] = []
  const activities: unknown[] = []
  const lifecycle: StructuredAgentSessionLifecycleEvent[] = []
  const childWork: AgentChildWorkEvidence[] = []
  const resumePoints: unknown[] = []
  const workCleared: string[] = []

  const events: StructuredAgentSessionEventSink = {
    appendItem: () => ({ accepted: true }),
    appendTombstone: () => ({ accepted: true }),
    publish: () => {},
    tryAppendTransition: (transition) => {
      transitions.push(transition)
      return { accepted: true }
    },
    setActivity: (activity) => {
      activities.push(activity)
    }
  }

  const baseEnv: Record<string, string> = { FAKE_MUSE_SCENARIO: scenario }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      baseEnv[key] = value
    }
  }

  const launch: MuseMspResolvedLaunch = {
    command: process.execPath,
    prefixArgs: ['-e', FAKE_MUSE_SERVER_SCRIPT],
    args: ['serve'],
    cwd: process.cwd(),
    env: baseEnv,
    envToDelete: [],
    accountDir: '/tmp/fake-muse-account',
    previous: null,
    resumeSessionId: null,
    resumeCursor: null,
    permissionMode: 'ask',
    approvalMode: 'onRequest',
    disableApprovalJudge: true,
    developerPrompt: 'Bot standing instructions',
    mcpServers: {
      'orca-bot': { transport: 'stdio', command: 'node', args: ['mcp.js'], mode: 'optional' }
    },
    orcaMcpServerNames: ['orca-bot'],
    readOnly: false,
    toolFree: false,
    ...overrides
  }

  const adapter = new MuseMspSessionAdapter({
    resolveLaunch: async () => launch,
    resolveEnvironment: async () => launch.env,
    readProcessStartTime: async () => 123456,
    onLifecycle: (event) => lifecycle.push(event),
    onChildWorkEvidence: (_sessionId, evidence) => childWork.push(evidence),
    onWorkCleared: (sessionId) => workCleared.push(sessionId),
    persistResumePoint: async (point) => {
      resumePoints.push(point)
    },
    logger: { warn: () => {}, error: () => {} },
    ...(openConnection ? { openConnection } : {})
  })

  return {
    adapter,
    events,
    transitions,
    activities,
    lifecycle,
    childWork,
    resumePoints,
    workCleared,
    launch
  }
}

export const IDENTITY = {
  hostId: 'local',
  sessionId: 'orca-muse-1',
  workspaceId: 'ws-1',
  agent: 'muse' as const,
  providerHandle: null
}

export function serializedTransitions(transitions: readonly unknown[]): string {
  return JSON.stringify(transitions)
}

export const FULL_ACCESS_LAUNCH = {
  permissionMode: 'full-access',
  approvalMode: 'allowAll',
  disableApprovalJudge: false
} as const

export function approvalModesSet(transitions: readonly unknown[]): string[] {
  const sent = serializedTransitions(transitions).matchAll(/approval-mode:(\w+)/g)
  return [...new Set([...sent].map((match) => match[1]))]
}

export async function acquireAndOpen(
  h: ReturnType<typeof createFakeMuseHarness>,
  permissionMode?: () => AgentChatPermissionChoice
): Promise<void> {
  const acq = await h.adapter.acquire({
    identity: IDENTITY,
    fence: 1,
    spawnToken: 'spawn-permission',
    events: h.events
  })
  await h.adapter.open({
    sessionId: IDENTITY.sessionId,
    fence: 1,
    acquisitionGeneration: acq.acquisitionGeneration,
    signal: AbortSignal.timeout(5_000),
    ...(permissionMode ? { permissionMode } : {})
  })
}

export function createFakeMuseSessionRecord(sessionId: string): AgentSessionRecord {
  return {
    schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'git-worktree'
    },
    provider: 'muse',
    providerHandleChain: [],
    accountHome: { variable: 'XDG_DATA_HOME', path: '/tmp/a' },
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'k1',
      claimStatus: 'live',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1,
    updatedAt: 1
  }
}

export function compactFakeMuseSession(adapter: MuseMspSessionAdapter, id: string) {
  const turnId = `compact:cm-${id}`
  return adapter.compact({
    sessionId: IDENTITY.sessionId,
    fence: 1,
    command: {
      clientMessageId: `cm-${id}`,
      turnId,
      identity: { provider: 'orca', clientMessageId: `command-turn:cm-${id}` },
      resultIdentity: { provider: 'orca', clientMessageId: `command-result:cm-${id}` },
      running: agentJournalTurnBody({
        turnId,
        userItemId: `u-${id}`,
        startedAt: 1_700_000_000_000,
        state: 'running'
      })
    }
  })
}

export function stubMspConnection(overrides: Partial<MspConnection> = {}): MspConnection {
  return {
    closed: false,
    pid: undefined,
    spawned: Promise.resolve(),
    process: null,
    initializeResult: null,
    grantedCapabilities: new Set(),
    experimentalApi: false,
    initialize: async () => ({ grantedCapabilities: [], experimentalApi: false }),
    request: async () => {
      throw new Error('unused')
    },
    command: async () => {
      throw new Error('unused')
    },
    notify: async () => {},
    pauseReading: () => {},
    resumeReading: () => {},
    close: async () => null,
    ...overrides
  }
}

export async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 5_000,
  describeFailure?: () => string
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  const extra = describeFailure ? `\n${describeFailure()}` : ''
  throw new Error(`Timed out waiting for MSP condition${extra}`)
}
