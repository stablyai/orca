import { expect, it } from 'vitest'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { launchedAgentSessionAccount } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import { agentAccessDenial } from '../../../../shared/agent-accounts/access/agent-access-policy'
import { acquireCodexStructuredSession } from './codex-structured-session-acquire'
import { CodexAcquisitionRegistry } from '../session-lifecycle/codex-structured-session-state'
import { createCodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'

async function acquire(relay: NonNullable<CodexAppServerConnection['relay']>) {
  const acquired = await acquireCodexStructuredSession({
    input: {
      identity: {
        sessionId: 'synthetic-chat',
        workspaceId: 'synthetic-workspace',
        hostId: 'local',
        agent: 'codex',
        providerHandle: null
      },
      fence: 2,
      spawnToken: 'synthetic-token'
    },
    deps: {
      resolveLaunch: async () => ({
        command: 'synthetic-codex',
        args: ['app-server'],
        cwd: '/synthetic/project',
        codexHome: '/synthetic/beta',
        resumeThreadId: 'synthetic-thread',
        accessAccountId: 'beta',
        enforceAccountAccess: false
      }),
      openConnection: async () => ({
        pid: 42000,
        closed: false,
        relay,
        request: async () => ({}),
        notify: () => {},
        respond: () => true,
        respondWithError: () => {},
        close: async () => true
      }),
      readProcessStartTime: async () => 1,
      mintAcquisitionGeneration: () => 'synthetic-generation'
    },
    sessions: new Map(),
    acquisitions: new CodexAcquisitionRegistry(),
    notificationRetries: createCodexStructuredNotificationRetry({
      sessionFor: () => undefined,
      translate: () => ({ accepted: true })
    }),
    deliver: () => {},
    handleServerRequest: () => {},
    handleUnhandledFrame: () => {},
    forceCloseUnexpected: async () => true
  })
  return launchedAgentSessionAccount(
    {
      ...agentSessionRecordFixture(),
      launchedAccount: {
        fence: 1,
        accountHome: { variable: 'CODEX_HOME', path: '/synthetic/alpha' },
        accessAccountId: 'alpha'
      }
    },
    {
      fence: 2,
      launchedAccountHome: acquired.accountHome,
      accessAccountId: acquired.accessAccountId,
      ...(acquired.reattached ? { reattached: true } : {})
    }
  )
}

const relay = {
  ownServer: true,
  reattached: true,
  releaseOutput: () => {},
  endedWork: () => undefined,
  openWork: () => undefined
}

it.each([
  ['dedicated reattachment', relay],
  ['restored shared run', { ...relay, ownServer: false, reattached: false, rebuilt: true }]
])(
  'keeps the original account for later policy checks after an unrestricted %s',
  async (_, view) => {
    const launched = await acquire(view)
    expect(launched).toEqual({
      fence: 2,
      accountHome: { variable: 'CODEX_HOME', path: '/synthetic/alpha' },
      accessAccountId: 'alpha'
    })
    expect(
      agentAccessDenial({
        policy: {
          projects: { project: { agents: { codex: { accountIds: ['beta'] } } } },
          accounts: {}
        },
        projectIds: ['project'],
        agent: 'codex',
        accountId: launched?.accessAccountId
      })
    ).toBe('This agent account is not allowed in this project.')
  }
)

it('records the new account when a fresh thread joins a relayed shared server', async () => {
  expect(await acquire({ ...relay, ownServer: false, reattached: false, rebuilt: false })).toEqual({
    fence: 2,
    accountHome: { variable: 'CODEX_HOME', path: '/synthetic/beta' },
    accessAccountId: 'beta'
  })
})
