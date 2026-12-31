import { homedir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { encodeAgentSessionRecord } from '#shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { resolvePtySpawnHostEnv } from '../../ipc/pty/spawn/spawn-host-env'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { loadAgentSessionStoreRecordRow } from '../../runtime/agent-session/records/agent-session-record-rows'
import {
  listAgentSessionConversations,
  type AgentSessionStoreState
} from '../../runtime/agent-session/records/agent-session-store-state'
import {
  AgentSessionTabTable,
  agentSessionVisibleTabIndex
} from '../../runtime/agent-session/records/agent-session-tab-table'
import { noCodexResumeLaunch } from './codex-resume'
import {
  admitResumeSpawn,
  chooseSavedResumeFreshLaunch,
  dropAgentLaunch,
  type ResumeSpawnArgs
} from './saved-resume-admission'

const providerSession = { key: 'session_id', id: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60' } as const
const adopted = agentSessionRecordFixture({
  sessionId: 'chat-adopted',
  providerHandleChain: [
    {
      linkId: 'link-1',
      origin: 'adopted',
      mintedAtFence: 1,
      observedAt: 0,
      handle: claudeProviderHandle(providerSession.id, null)
    }
  ]
})

function restore(
  lease: Record<string, unknown> = {},
  sessionTabs: AgentSessionTabTable | null = new AgentSessionTabTable()
) {
  const state: AgentSessionStoreState = {
    records: new Map(),
    unreadableRecords: new Map(),
    operations: new Map(),
    retiredClaimKeys: [],
    sessionTabs
  }
  const row = encodeAgentSessionRecord(adopted)
  loadAgentSessionStoreRecordRow(
    state,
    adopted.sessionId,
    JSON.stringify({ ...row, lease: { ...row.lease, ...lease } }),
    false
  )
  const runtime = {
    parts: {
      host: {
        openAgentSessionRecordStore: async () => ({
          listConversations: () => listAgentSessionConversations(state),
          getVisibleSessionTabIndex: () => agentSessionVisibleTabIndex(state)
        })
      },
      chats: { mayRunInAnotherTerminal: async () => false }
    }
  }
  return {
    runtime,
    spawn: () =>
      admitResumeSpawn(
        runtime,
        { launchAgent: 'claude', resumeOrigin: 'saved', resumeProviderSession: providerSession },
        null
      )
  }
}

it('requires proof that the adopted chat tab is closed', async () => {
  const visible = new AgentSessionTabTable([['tab', adopted.sessionId]])
  expect((await restore({}, visible).spawn())?.verdict).toBe('chat-home')
  expect((await restore({}, null).spawn())?.verdict).toBe('unverifiable')
})

it.each([
  { runtimeFence: 2 },
  { minimumNextFence: 2 },
  { unreconciled: true },
  { minimumNextFence: 'unreadable' }
])('refuses an unproven writer even with the tab closed: %o', async (lease) => {
  expect((await restore(lease).spawn())?.verdict).toBe('chat-writing')
})

async function prepareHostEnv(
  env: Record<string, string>,
  overrides: { isRemote?: boolean; runtime?: 'host' | 'wsl' } = {}
) {
  return resolvePtySpawnHostEnv({
    isRemote: overrides.isRemote,
    launchAgent: 'claude',
    command: `claude --resume ${providerSession.id}`,
    resumeProviderSession: providerSession,
    env,
    cwd: '/workspace',
    shellOverride: undefined,
    expectedWslDistro: overrides.runtime === 'wsl' ? 'Ubuntu' : null,
    codexSelectionTarget:
      overrides.runtime === 'wsl' ? { runtime: 'wsl', wslDistro: 'Ubuntu' } : { runtime: 'host' },
    preAdopted: false,
    isDaemonHostSpawn: false,
    sessionId: undefined,
    callerNamedSession: false,
    mintedSessionId: false,
    resumeOnSelectedAccount: false,
    emptySessionIdSkipsHostEnv: true,
    requestedAgentTeamsPath: undefined,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: non-daemon host env prep does not touch provider methods.
    provider: {} as IPtyProvider,
    deps: {
      prepareCodexResumeHome: () => null,
      resolveCodexResumeLaunch: async (command) => noCodexResumeLaunch(command),
      noCodexResumeLaunch,
      reconcileSharedRuntimeResumeHome: async (home) => home.codexHomePath,
      stripSequencedStartupResumeArgv: (launchEnv) => launchEnv
    }
  })
}

it('drops agent env values typed with ~/ or full paths on refused restore while keeping different values', async () => {
  const home = homedir()
  const visible = new AgentSessionTabTable([['tab', adopted.sessionId]])
  const { runtime } = restore({}, visible)
  const agentEnv = {
    AGENT_TILDE: '~/agent-dir',
    AGENT_FULL: '/opt/agent',
    ORCA_AGENT_NOTE: '~/literal',
    SAME_NAME_OTHER_VALUE: '~/from-agent',
    ORCA_OTHER_VALUE: '~/from-agent'
  }
  const args: ResumeSpawnArgs = {
    launchAgent: 'claude',
    resumeOrigin: 'saved',
    resumeProviderSession: providerSession,
    launchConfig: { agentArgs: '', agentEnv },
    env: {
      AGENT_TILDE: '~/agent-dir',
      AGENT_FULL: '/opt/agent',
      ORCA_AGENT_NOTE: '~/literal',
      SAME_NAME_OTHER_VALUE: '/other/dir',
      ORCA_OTHER_VALUE: `${home}/from-agent`,
      SHELL_ONLY: 'keep',
      ORCA_AGENT_LAUNCH_TOKEN: 'token-1'
    }
  }
  const hostEnv = await prepareHostEnv(args.env!)
  expect(hostEnv.env?.AGENT_TILDE).toBe(`${home}/agent-dir`)
  expect(hostEnv.env?.ORCA_AGENT_NOTE).toBe('~/literal')

  const options: ResumeSpawnArgs = { env: { ...hostEnv.env } }
  const admission = await chooseSavedResumeFreshLaunch(runtime, args, null, options, null)
  expect(admission?.verdict).toBe('chat-home')
  expect(options.env).toEqual({
    SAME_NAME_OTHER_VALUE: '/other/dir',
    ORCA_OTHER_VALUE: `${home}/from-agent`,
    SHELL_ONLY: 'keep'
  })
  expect(args.env).toEqual({
    SAME_NAME_OTHER_VALUE: '/other/dir',
    ORCA_OTHER_VALUE: `${home}/from-agent`,
    SHELL_ONLY: 'keep'
  })
})

it('does not expand ~/ against this host home for WSL or remote spawns', async () => {
  const wslEnv = await prepareHostEnv({ AGENT_TILDE: '~/guest' }, { runtime: 'wsl' })
  const remoteEnv = await prepareHostEnv({ AGENT_TILDE: '~/remote' }, { isRemote: true })
  expect(wslEnv.env?.AGENT_TILDE).toBe('~/guest')
  expect(remoteEnv.env?.AGENT_TILDE).toBe('~/remote')
})

it('matches agent env variable names case-insensitively on Windows and keeps ORCA_ values as typed', () => {
  const home = homedir()
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  try {
    const options: ResumeSpawnArgs = {
      launchConfig: {
        agentArgs: '',
        agentEnv: {
          agent_tilde: '~/agent-dir',
          orca_note: '~/literal',
          keep_other: '~/from-agent'
        }
      },
      env: {
        AGENT_TILDE: `${home}/agent-dir`,
        ORCA_NOTE: '~/literal',
        KEEP_OTHER: '/different/dir',
        orca_agent_launch_token: 'token-1',
        SHELL_ONLY: 'keep'
      }
    }
    dropAgentLaunch(options)
    expect(options.env).toEqual({
      KEEP_OTHER: '/different/dir',
      SHELL_ONLY: 'keep'
    })
  } finally {
    platformSpy.mockRestore()
  }
})
