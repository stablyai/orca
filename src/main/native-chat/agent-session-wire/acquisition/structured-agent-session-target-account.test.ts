import { writeFile } from 'node:fs/promises'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { createClaudeAccountRouting } from '../host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { claudeStructuredLaunchPart } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { withClaudeConfigDirEnv } from '../../../claude/structured/launch/claude-config-dir-pin'
import { ClaudeAcquisitionRegistry } from '../../../claude/structured/claude-structured-session-state'
import { ClaudePromptRegistry } from '../../../claude/structured/permissions/claude-prompt-registry'
import { resolveClaudeAcquisitionLaunch } from '../../../claude/structured/launch/claude-structured-acquisition-launch'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

async function setup() {
  let proof: ClaudeAccountRecipe | undefined
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (request) => {
        const acquired = await adapter.acquire(request)
        if (!proof) {
          return acquired
        }
        return {
          ...acquired,
          launchAccount: {
            kind: 'fresh',
            route: proof.route,
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: proof.home },
            accountAcquisition: { generation: acquired.acquisitionGeneration, recipe: proof }
          }
        }
      }
    })
  })
  const accounts = createClaudeAccountRouting().install(rig.root, () => rig.store)
  const overlay: Record<string, string> = {}
  const inherited: Record<string, string> = {}
  const record = rig.store.requireWritableRecord(SESSION)
  const resolve = composeStructuredLaunch(
    CLAUDE_STRUCTURED_AGENT,
    {
      store: rig.store,
      resolveWorkspacePath: async () => rig.root,
      resolveBaseEnvironment: async () => inherited,
      resolveAgentLaunchEnv: () => overlay,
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

  const dispose = async () => {
    accounts.uninstall()
    await rig.dispose()
  }
  return {
    rig,
    accounts,
    overlay,
    inherited,
    resolve,
    input,
    dispose,
    report: (recipe: ClaudeAccountRecipe) => {
      proof = recipe
    }
  }
}

it('binds the Claude launch to a saved profile independently of selection and replay authority', async () => {
  const { accounts, resolve, input, dispose } = await setup()
  try {
    await writeFile(
      claudeStateFile(accounts.homeB.path),
      JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
    )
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
    await dispose()
  }
})

it('pins the overlay before the shell and preserves an explicit default at spawn', async () => {
  const { accounts, rig, overlay, inherited, resolve, input, dispose } = await setup()
  try {
    const targetAccount = { accountId: null, current: () => true }
    const request = { ...input, targetAccount }
    const fallback = await resolve(request)
    expect(fallback.accountRecipe).toEqual({
      route: 'system',
      home: accounts.systemHome.path,
      configDir: null
    })
    inherited.CLAUDE_CONFIG_DIR = join(homedir(), '.claude')
    const shell = await resolve(request)
    expect(shell.env.CLAUDE_CONFIG_DIR).toBe(inherited.CLAUDE_CONFIG_DIR)
    expect(shell.accountRecipe).toEqual({
      route: 'system',
      home: inherited.CLAUDE_CONFIG_DIR,
      configDir: inherited.CLAUDE_CONFIG_DIR
    })
    overlay.CLAUDE_CONFIG_DIR = join(rig.root, 'work')
    const launch = await resolve(request)
    expect(launch.accountRecipe).toEqual({
      route: 'system',
      home: overlay.CLAUDE_CONFIG_DIR,
      configDir: overlay.CLAUDE_CONFIG_DIR
    })
    const spawn = await captureSpawn(resolve, request)
    expect(spawn.env?.CLAUDE_CONFIG_DIR).toBe(overlay.CLAUDE_CONFIG_DIR)
    await expect(spawn.beforeSpawn?.(spawn.cwd, spawn.env!)).resolves.toBeUndefined()
    await expect(spawn.beforeSpawn?.(spawn.cwd, inherited)).rejects.toMatchObject({
      reason: 'accountSwitchInProgress'
    })
  } finally {
    await dispose()
  }
})

async function captureSpawn(
  resolveLaunch: Awaited<ReturnType<typeof setup>>['resolve'],
  request: Parameters<typeof resolveLaunch>[0]
) {
  const acquisitions = new ClaudeAcquisitionRegistry()
  return resolveClaudeAcquisitionLaunch({
    input: { ...request, fence: 1 },
    deps: { resolveLaunch },
    sessions: new Map(),
    acquisitions,
    exits: new Map(),
    ...acquisitions.start(SESSION, new ClaudePromptRegistry()),
    callbacks: {
      publish: () => {},
      deliver: () => {},
      emit: () => {},
      handleExit: () => {},
      finishClose: () => {},
      settleExit: async () => {}
    }
  })
}

it('rechecks authority, login and outside credentials in the final spawn environment', async () => {
  const { accounts, resolve, input, dispose } = await setup()
  try {
    await writeFile(
      claudeStateFile(accounts.homeB.path),
      JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
    )
    let current = true
    const spawn = await captureSpawn(resolve, {
      ...input,
      targetAccount: { accountId: 'b', current: () => current }
    })
    const check = (env: Record<string, string> = {}) =>
      spawn.beforeSpawn!(spawn.cwd, { ...spawn.env, ...env })
    accounts.select(null)
    await expect(
      check({ ANTHROPIC_CUSTOM_HEADERS: 'X-Trace: test', CLAUDE_CODE_USE_FOUNDRY: '0' })
    ).resolves.toBeUndefined()
    await expect(
      check({ ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer test' })
    ).rejects.toMatchObject({ reason: 'managedAccountEnvOverride' })
    await expect(check({ CLAUDE_CODE_USE_FOUNDRY: '1' })).rejects.toMatchObject({
      reason: 'managedAccountEnvOverride'
    })
    current = false
    await expect(check()).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    current = true
    accounts.removeAccount('b')
    await expect(check()).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
  } finally {
    await dispose()
  }
})

it('accepts a covered system proof only for the matching saved login and refuses a replayed target', async () => {
  const { rig, accounts, resolve, input, dispose, report } = await setup()
  try {
    await writeFile(
      claudeStateFile(undefined, join(rig.root, 'personal')),
      JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
    )
    const launch = await captureSpawn(resolve, input)
    expect(launch.accountRecipe).toMatchObject({ route: 'system', home: accounts.systemHome.path })
    await expect(
      launch.beforeSpawn?.(launch.cwd, withClaudeConfigDirEnv(launch.env, launch.claudeConfigDir))
    ).resolves.toBeUndefined()
    report(launch.accountRecipe!)
    const { host, store } = rig
    const { sessions, lifetime } = host.collaboratorsForTests()
    const stop = async () => {
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      await host.serialize(SESSION, () =>
        lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      return hostTestAttachParams(store.requireWritableRecord(SESSION).lease.runtimeFence, {
        agent: 'claude',
        provider: 'claude',
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' },
        providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null }
      })
    }
    const params = await stop()
    const attach = () =>
      host.attach(QUEUED_RIG_CALLER, params, { targetAccount: input.targetAccount })
    expect(await attach()).toMatchObject({ ok: true })
    expect(store.requireWritableRecord(SESSION).launchedAccount?.route).toBe('system')
    expect(await attach()).toMatchObject({
      ok: false,
      refusal: { details: { reason: 'accountSwitchInProgress' } }
    })
    expect(rig.starts).toHaveBeenCalledTimes(2)
    const next = await stop()
    expect(
      await host.attach(QUEUED_RIG_CALLER, next, {
        targetAccount: { accountId: 'a', current: () => true }
      })
    ).toMatchObject({ ok: false })
    expect(rig.starts).toHaveBeenCalledTimes(3)
    expect(store.requireWritableRecord(SESSION).lease.ownerProcess).toBeNull()
  } finally {
    await dispose()
  }
})
