import { codexRunAccount } from '../../../codex/structured/launch/codex-structured-launch-account'
import { PI_RPC_AGENT } from '../../../pi/rpc-agent-definition'
import { writeFile } from 'node:fs/promises'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { createClaudeAccountRouting } from '../host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { claudeStructuredLaunchPart } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { expect, it } from 'vitest'
import { setProviderRelayRunPlacement } from '../../../provider-relay/app-provider-relays'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { launchedUnderOtherAccount } from '../recovery/structured-agent-session-outgrown-child'

it.each([true, false])('opens a kept child with only its proved home (known=%s)', async (known) => {
  const first = { variable: 'CODEX_HOME', path: '/profiles/a' }
  const selected = { variable: 'CODEX_HOME', path: '/profiles/b' }
  let kept = false
  const opened: unknown[] = []
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        setProviderRelayRunPlacement(SESSION, {
          kind: 'relayed',
          relayId: 'relay',
          daemon: { instance: 'daemon', pid: 500, startedAtMs: 1000 }
        })
        return {
          ...(await adapter.acquire(input)),
          ...(kept
            ? {
                launchAccount: { kind: 'kept' as const },
                accountHome: selected,
                accountKey: 'b'
              }
            : known
              ? {
                  launchAccount: {
                    kind: 'fresh' as const,
                    route: 'system' as const,
                    accountHome: first
                  },
                  accountHome: first
                }
              : {})
        }
      },
      open: (input) => {
        opened.push(input.accountHome)
        return adapter.open(input)
      }
    })
  })
  try {
    const { host, store } = rig
    const { sessions, lifetime } = host.collaboratorsForTests()
    const ready = () => eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    await ready()
    await host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    kept = true
    const fence = store.getRecord(SESSION)!.lease.runtimeFence
    expect(await host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(fence))).toMatchObject({
      ok: true
    })
    await ready()
    const child = sessions.get(SESSION)!.child!
    expect(child.accountKey).toBeUndefined()
    expect(child.accountHome).toEqual(known ? first : undefined)
    expect(opened.at(-1)).toEqual(known ? first : undefined)
    expect(await launchedUnderOtherAccount(child, async () => selected, undefined)).toBe(known)
    expect(
      await launchedUnderOtherAccount(child, async () => selected, undefined, undefined, true)
    ).toBe(false)
    expect(
      await launchedUnderOtherAccount(
        child,
        async () => selected,
        undefined,
        () => true,
        true
      )
    ).toBe(true)
    expect(await launchedUnderOtherAccount(child, async () => first, undefined)).toBe(false)
  } finally {
    await rig.dispose()
  }
})

it('preserves a kept child launch note account key on normal reattach so account switches retire it', async () => {
  let kept = false
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        setProviderRelayRunPlacement(SESSION, {
          kind: 'relayed',
          relayId: 'relay',
          daemon: { instance: 'daemon', pid: 500, startedAtMs: 1000 }
        })
        return {
          ...(await adapter.acquire(input)),
          ...(kept
            ? {
                launchAccount: { kind: 'kept' as const, keptAccountKey: 'acct-a' },
                accountKey: 'acct-a'
              }
            : {
                launchAccount: {
                  kind: 'fresh' as const,
                  route: 'managed' as const,
                  accountId: 'acct-a'
                },
                accountKey: 'acct-a'
              })
        }
      }
    })
  })
  try {
    const { host, store } = rig
    const { sessions, lifetime } = host.collaboratorsForTests()
    const ready = () => eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    await ready()
    await host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    kept = true
    const fence = store.getRecord(SESSION)!.lease.runtimeFence
    expect(await host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(fence))).toMatchObject({
      ok: true
    })
    await ready()
    const child = sessions.get(SESSION)!.child!
    expect(child.accountKey).toBe('acct-a')
    expect(await launchedUnderOtherAccount(child, undefined, () => 'acct-b')).toBe(true)
    expect(await launchedUnderOtherAccount(child, undefined, () => 'acct-b', undefined, true)).toBe(
      false
    )
    expect(await launchedUnderOtherAccount(child, undefined, () => 'acct-a')).toBe(false)
  } finally {
    await rig.dispose()
  }
})

it.each(['match', 'wrong account', 'wrong home', 'kept'])(
  'checks a named Codex proof and releases rejected starts: %s',
  async (mode) => {
    const home = '/profiles/a'
    let running = false
    const rig = await createQueuedMessageTestRig({
      restartable: true,
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => {
          const acquired = await adapter.acquire(input)
          if (!input.targetAccount) {
            return acquired
          }
          running = true
          const launchAccount =
            mode === 'kept'
              ? { kind: 'kept' as const }
              : codexRunAccount({
                  codexHome: home,
                  checkNamed: () => {},
                  launchAccount: {
                    route: 'managed',
                    accountId: mode === 'wrong account' ? 'b' : 'a',
                    codexHome: mode === 'wrong home' ? '/profiles/b' : home
                  }
                })
          return { ...acquired, launchAccount }
        },
        releaseAcquisition: async (input) => {
          const released = await adapter.releaseAcquisition!(input)
          if (released) {
            running = false
          }
          return released
        }
      })
    })
    try {
      const { host, store } = rig
      const { sessions, lifetime } = host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      await host.serialize(SESSION, () =>
        lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      const fence = store.requireWritableRecord(SESSION).lease.runtimeFence
      const result = await host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(fence), {
        targetAccount: { accountId: 'a', current: () => true }
      })
      expect(result.ok).toBe(mode === 'match')
      expect(running).toBe(mode === 'match')
      const record = store.requireWritableRecord(SESSION)
      if (mode === 'match') {
        expect(record.launchedAccount).toMatchObject({
          route: 'managed',
          accountId: 'a',
          accountHome: { path: home }
        })
      } else {
        expect(record.lease.ownerProcess).toBeNull()
      }
    } finally {
      await rig.dispose()
    }
  }
)

it('binds the Claude launch to a saved profile independently of selection and replay authority', async () => {
  const rig = await createQueuedMessageTestRig({ agent: 'claude' })
  const accounts = createClaudeAccountRouting().install(rig.root, () => rig.store)
  try {
    await writeFile(
      claudeStateFile(accounts.homeB.path),
      JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
    )
    const record = rig.store.requireWritableRecord(SESSION)
    const resolve = composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      {
        store: rig.store,
        resolveWorkspacePath: async () => rig.root,
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({})
      },
      claudeStructuredLaunchPart({
        resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
        resolveLaunchArgs: () => [],
        resolveAuthPolicy: () => ({ account: 'system' }),
        hasTranscript: async ({ claudeConfigDir }) => claudeConfigDir === accounts.homeB.path
      })
    )
    const input = {
      identity: {
        sessionId: SESSION,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: 'claude' as const,
        providerHandle: record.providerHandleChain.at(-1)!.handle
      },
      spawnToken: 'fresh',
      targetAccount: { accountId: 'b', current: () => true }
    }
    const unsupported = composeStructuredLaunch(
      PI_RPC_AGENT,
      {
        store: rig.store,
        resolveWorkspacePath: async () => rig.root,
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({})
      },
      async () => {
        throw new Error('unexpected provider launch')
      }
    )
    await expect(unsupported(input)).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    const launch = await resolve(input)
    expect(launch.accountRecipe).toEqual({
      route: 'managed',
      accountId: 'b',
      home: accounts.homeB.path
    })
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    expect(launch.resumesTranscript).toBe(true)
    await expect(resolve({ ...input, accountFence: accounts.homeA })).rejects.toMatchObject({
      reason: 'accountSwitchInProgress'
    })
    await expect(
      resolve({ ...input, targetAccount: { accountId: null, current: () => false } })
    ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    const system = await resolve({
      ...input,
      targetAccount: { accountId: null, current: () => true }
    })
    expect(system.accountRecipe).toMatchObject({ route: 'system', home: accounts.systemHome.path })
    accounts.removeAccount('b')
    await expect(resolve(input)).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
  } finally {
    accounts.uninstall()
    await rig.dispose()
  }
})
