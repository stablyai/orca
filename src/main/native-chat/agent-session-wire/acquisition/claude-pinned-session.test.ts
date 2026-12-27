import { writeFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { createClaudeAccountRouting } from '../host/testing/structured-agent-session-claude-account-routing.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead
} from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { claudeStructuredLaunchPart } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { claudeSessionPinnedHome } from '../../../claude/structured/launch/claude-launch-account'
import { checkClaudeAcquiredTarget } from '../../../claude/structured/launch/claude-acquired-account-proof'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'

afterEach(() => vi.unstubAllEnvs())

function resolver(store: AgentSessionRecordStore, root: string) {
  const sources = {
    store,
    resolveWorkspacePath: async () => root,
    resolveBaseEnvironment: async () => ({ HOME: root, USERPROFILE: root }),
    resolveAgentEnvironment: async () => ({}),
    resolveAgentLaunchEnv: () => ({})
  }
  const part = claudeStructuredLaunchPart({
    resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
    resolveLaunchArgs: () => [],
    resolveAuthPolicy: () => ({ account: 'system' }),
    hasTranscript: async () => true
  })
  return {
    launch: composeStructuredLaunch(CLAUDE_STRUCTURED_AGENT, sources, part),
    read: composeStructuredLaunchRead(CLAUDE_STRUCTURED_AGENT, sources, part)
  }
}

it('starts and resumes the saved account despite a different selection, refusing its removal', async () => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC|CLAUDE)/i.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
  const routing = createClaudeAccountRouting()
  let accounts!: ReturnType<typeof routing.install>
  let resolve!: ReturnType<typeof resolver>
  const homes: string[] = []
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { claudeAccount: { accountId: 'b' } },
    beforeAttach: (host, root) => {
      accounts = routing.install(root, () => host.deps.store)
      writeFileSync(
        claudeStateFile(accounts.homeB.path),
        JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
      )
      resolve = resolver(host.deps.store, root)
    },
    hostDeps: {
      launchAccountHome: async (record) => ({
        variable: 'CLAUDE_CONFIG_DIR',
        path: await claudeSessionPinnedHome(record.claudeAccount!.accountId, {})
      })
    },
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (request) => {
        const launch = await resolve.launch({
          identity: request.identity,
          spawnToken: request.spawnToken,
          targetAccount: request.targetAccount
        })
        homes.push(launch.claudeConfigDir)
        const acquired = await adapter.acquire(request)
        const recipe = launch.accountRecipe!
        return {
          ...acquired,
          launchAccount: {
            kind: 'fresh',
            route: recipe.route,
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: recipe.home },
            accountAcquisition: { generation: acquired.acquisitionGeneration, recipe }
          }
        }
      }
    })
  })
  try {
    expect(rig.store.requireWritableRecord(SESSION).claudeAccount).toEqual({ accountId: 'b' })
    const stop = async () => {
      await eventually(() =>
        expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
      )
      await rig.host.serialize(SESSION, () =>
        rig.host
          .collaboratorsForTests()
          .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      const record = rig.store.requireWritableRecord(SESSION)
      return hostTestAttachParams(record.lease.runtimeFence, {
        agent: 'claude',
        provider: 'claude',
        accountHome: record.accountHome,
        providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null }
      })
    }
    accounts.select('a')
    expect(
      await claudeSessionPinnedHome(null, {
        CLAUDE_CONFIG_DIR: accounts.homeA.path,
        ORCA_CLAUDE_INJECTED_CONFIG_DIR: accounts.homeA.path
      })
    ).toBe(accounts.systemHome.path)
    const record = rig.store.requireWritableRecord(SESSION)
    const process = record.lease.ownerProcess
    if (!process) {
      throw new Error('The started session has no owner')
    }
    const kept = {
      process,
      acquisitionGeneration: 'kept-generation',
      launchAccount: { kind: 'kept' as const, accountAcquisitionGeneration: 'kept-generation' }
    }
    const target = { accountId: 'b', current: () => true }
    await expect(checkClaudeAcquiredTarget(target, record, kept)).rejects.toThrow()
    const relayed = {
      ...record,
      lastRunPlacement: {
        kind: 'relayed' as const,
        fence: record.lease.runtimeFence,
        relayId: 'kept-relay',
        daemon: { instance: 'daemon-start', pid: 123, startedAtMs: 1 },
        agent: process
      }
    }
    await expect(checkClaudeAcquiredTarget(target, relayed, kept)).resolves.toBeUndefined()
    await expect(
      checkClaudeAcquiredTarget(target, relayed, {
        ...kept,
        process: { ...process, spawnToken: 'another-process' }
      })
    ).rejects.toThrow()
    await expect(
      checkClaudeAcquiredTarget(target, { ...relayed, acquiredAccount: undefined }, kept)
    ).rejects.toThrow()
    const catalog = await resolve.read({
      sessionId: SESSION,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: 'claude',
      providerHandle: record.providerHandleChain.at(-1)?.handle ?? null
    })
    expect(catalog.claudeConfigDir).toBe(accounts.homeB.path)
    expect(await rig.host.attach(QUEUED_RIG_CALLER, await stop())).toMatchObject({ ok: true })
    expect(homes).toEqual([accounts.homeB.path, accounts.homeB.path])
    const next = await stop()
    accounts.removeAccount('b')
    expect(await rig.host.attach(QUEUED_RIG_CALLER, next)).toMatchObject({ ok: false })
    expect(homes).toHaveLength(2)
  } finally {
    accounts.uninstall()
    await rig.dispose()
  }
})
