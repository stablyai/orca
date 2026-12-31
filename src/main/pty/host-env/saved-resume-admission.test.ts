import { homedir } from 'node:os'
import { expect, it } from 'vitest'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { encodeAgentSessionRecord } from '#shared/agent-session/lifecycle/records/agent-session-record-stored-form'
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
import { makeRuntimePtySpawnTestDeps } from '../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
import { createRuntimePtySpawnState } from '../../ipc/pty/runtime/spawn-state'
import { prepareSavedPtyResume } from '../../ipc/pty/spawn/spawn-resume'
import { admitResumeSpawn } from './saved-resume-admission'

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

async function refusedRestore(
  runtime: 'host' | 'wsl',
  agentEnv: Record<string, string>,
  prepared: Record<string, string>
) {
  const deps = makeRuntimePtySpawnTestDeps()
  const visible = new AgentSessionTabTable([['tab', adopted.sessionId]])
  const chat = restore({}, visible).runtime
  Object.assign(deps, { runtime: { parts: { ...chat.parts, resume: {} } } })
  const ctx = createRuntimePtySpawnState(deps, {
    cols: 80,
    rows: 24,
    launchAgent: 'claude',
    resumeOrigin: 'saved',
    resumeProviderSession: providerSession,
    env: { ...agentEnv, DIFFERENT: '/project' }
  })
  ctx.codexSelectionTarget = { runtime, wslDistro: null }
  ctx.isDaemonHostSpawn = true
  ctx.spawnOptions.env = { ...prepared, DIFFERENT: '/project' }
  const choose = await prepareSavedPtyResume(ctx, {
    sessionId: undefined,
    paneKey: null,
    launchConfig: { agentArgs: '', agentEnv }
  })
  await choose()
  expect(ctx.resumeAdmission?.verdict).toBe('chat-home')
  expect(ctx.args.env).toEqual({ DIFFERENT: '/project' })
  return ctx.spawnOptions.env
}

it('drops expanded and full agent paths and mirrored proxies on refused restore', async () => {
  const agent = {
    DIR: '~/dir',
    FULL: '/opt/agent',
    HTTP_PROXY: '~/p',
    ORCA_NOTE: '~/literal',
    DIFFERENT: '~/agent'
  }
  const proxy = `${homedir()}/p`
  const env = await refusedRestore('host', agent, {
    ...agent,
    DIR: `${homedir()}/dir`,
    HTTP_PROXY: proxy,
    http_proxy: proxy
  })
  expect(env).toEqual({ DIFFERENT: '/project' })
})

it('drops unexpanded agent values and both proxy spellings on refused restore to unnamed WSL', async () => {
  const agent = { DIR: '~/dir', HTTP_PROXY: '~/p', DIFFERENT: '~/agent' }
  const env = await refusedRestore('wsl', agent, {
    ...agent,
    http_proxy: '~/p',
    toString: 'mine'
  })
  expect(env).toEqual({ DIFFERENT: '/project', toString: 'mine' })
})
