import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { isPlainRecord } from '#shared/validation/plain-record'
import { GROK_LAUNCH_SPEC } from '../../agent-acp/acp-launch-registry'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { createTestParams } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-create.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { acpRelayLaunchIdentity } from '../process/acp-kept-agent'
import { keptAcpLaunchPermission } from '../process/acp-kept-launch-permission'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

async function startGrokHostRig(options: {
  version?: string
  initializeResult: Record<string, unknown>
  secondarySessionId?: string
}) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-grok-auto-'))
  const opens: { method: string; meta: unknown }[] = []
  const prompts: string[] = []
  const providerSessions = new Map<string, string>()
  let latestChild: FakeAcpChild | undefined
  let nextProviderSession = 0

  const buildLaunch = async (
    chatId: string | undefined,
    permissionMode?: AgentChatPermissionChoice
  ) => {
    const existing = chatId ? providerSessions.get(chatId) : undefined
    return {
      spec: GROK_LAUNCH_SPEC,
      command: 'grok',
      prefixArgs: [],
      args: GROK_LAUNCH_SPEC.args({
        fullAccess: permissionMode === 'full-access',
        pluginDirs: []
      }),
      cwd: dataDirectory,
      env: {},
      envToDelete: [],
      fullAccess: permissionMode === 'full-access',
      ...(options.version ? { version: options.version } : {}),
      resume: existing
        ? { sessionId: existing, key: 'k', mayBeUnsaved: async () => false, lossKeys: [] }
        : null
    }
  }

  const adapter = new AcpStructuredSessionAdapter({
    spec: GROK_LAUNCH_SPEC,
    dataDirectory,
    logger: createStructuredAgentSessionLogger(),
    readProcessStartTime: async () => 1,
    resolveLaunch: ({ identity, permissionMode }) =>
      buildLaunch(identity.sessionId, permissionMode),
    readLaunch: (identity) => buildLaunch(identity.sessionId),
    connect: (spawn, connectOptions) => {
      const child = new FakeAcpChild(spawn, connectOptions)
      latestChild = child
      child.agent.on('initialize', (frame) => child.agent.reply(frame, options.initializeResult))
      for (const probe of [
        GROK_LAUNCH_SPEC.dialect.subagentStop?.probe.method,
        GROK_LAUNCH_SPEC.dialect.backgroundTaskStop?.probe.method
      ]) {
        if (probe) {
          child.agent.on(probe, (frame) => child.agent.fail(frame, -32601, 'Method not found'))
        }
      }
      child.agent.on('session/new', (frame) => {
        opens.push({
          method: 'session/new',
          meta: isPlainRecord(frame.params) ? frame.params._meta : undefined
        })
        const id = `grok-session-${++nextProviderSession}`
        const owner =
          nextProviderSession === 1
            ? HOST_TEST_SESSION
            : (options.secondarySessionId ?? HOST_TEST_SESSION)
        providerSessions.set(owner, id)
        child.agent.reply(frame, { sessionId: id })
      })
      child.agent.on('session/load', (frame) => {
        opens.push({
          method: 'session/load',
          meta: isPlainRecord(frame.params) ? frame.params._meta : undefined
        })
        child.agent.reply(frame, {})
      })
      child.agent.on('session/prompt', (frame) => {
        const blocks =
          isPlainRecord(frame.params) && Array.isArray(frame.params.prompt)
            ? frame.params.prompt
            : []
        const first = blocks[0]
        prompts.push(isPlainRecord(first) && typeof first.text === 'string' ? first.text : '')
        child.agent.reply(frame, { stopReason: 'end_turn' })
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeAcpChild implements the AcpStructuredConnection surface used by AcpStructuredSessionAdapter.
      return child as never
    }
  })
  const rig = await createQueuedMessageTestRig({
    hostDeps: {
      adapter,
      agents: new StructuredAgentRegistry([
        { definition: acpStructuredAgentDefinition(GROK_LAUNCH_SPEC), adapter }
      ])
    },
    attach: {
      provider: 'grok',
      agent: 'grok',
      providerHandle: undefined,
      accountHome: { variable: 'GROK_HOME', path: join(dataDirectory, '.grok') }
    }
  })
  return {
    rig,
    adapter,
    dataDirectory,
    opens,
    prompts,
    latestChild: () => latestChild,
    dispose: async () => {
      await rig.dispose()
      await adapter.closeAll()
      await rm(dataDirectory, { recursive: true, force: true })
    }
  }
}

describe('Grok ACP Auto-review host permission lifecycle', () => {
  it('sends _meta.autoMode: false on first-start unknown-version Auto fallback and keeps Ask on reattach and next send', async () => {
    const sessionId = 'grok-fallback-reattach'
    const initResult = {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true }
    }
    const env = await startGrokHostRig({
      initializeResult: initResult,
      secondarySessionId: sessionId
    })
    try {
      expect(
        await env.rig.host.create(
          QUEUED_RIG_CALLER,
          createTestParams(
            undefined,
            {
              provider: 'grok',
              agent: 'grok',
              accountHome: { variable: 'GROK_HOME', path: join(env.dataDirectory, '.grok') }
            },
            sessionId
          )
        )
      ).toMatchObject({ ok: true })
      const fence = env.rig.store.getRecord(sessionId)!.lease.runtimeFence
      await env.rig.store.replaceSessionOptions({
        sessionId,
        fence,
        permissionMode: 'auto',
        now: HOST_TEST_NOW + 1
      })
      env.opens.length = 0

      const relayIdentity = acpRelayLaunchIdentity(
        GROK_LAUNCH_SPEC,
        { fullAccess: false, toolsKey: 't' },
        undefined,
        'auto'
      )
      expect(relayIdentity.note).toBe('auto-pending tools=t account=null')

      expect(
        await env.rig.send('first turn', undefined, { sessionId, fence }).result
      ).toMatchObject({ ok: true })
      await eventually(() => expect(env.prompts).toEqual(['first turn']))
      expect(env.opens).toEqual([{ method: 'session/new', meta: { autoMode: false } }])
      expect(env.rig.store.getRecord(sessionId)?.permissionMode).toBe('ask')
      expect(env.adapter.runningPermissionMode(sessionId)).toBe('ask')

      // Reattaching with the unconfirmed launch note and versionless initialize keeps Ask rather than restoring Auto.
      const reattachedPermission = await keptAcpLaunchPermission(
        GROK_LAUNCH_SPEC,
        {
          reattached: true,
          child: {
            pid: 42,
            attachResult: { launchNote: relayIdentity.note },
            initializeLine: JSON.stringify({ jsonrpc: '2.0', id: 1, result: initResult })
          }
        },
        { fullAccess: false },
        { permissionMode: 'ask' }
      )
      expect(reattachedPermission).toMatchObject({
        permission: 'ask',
        launchArgsGrantFullAccess: false
      })
      expect(
        await keptAcpLaunchPermission(
          GROK_LAUNCH_SPEC,
          {
            reattached: true,
            child: {
              pid: 42,
              attachResult: { launchNote: relayIdentity.note },
              initializeLine: JSON.stringify({ jsonrpc: '2.0', id: 1, result: initResult })
            }
          },
          { fullAccess: false },
          { permissionMode: 'auto' }
        )
      ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })

      const currentFence = env.rig.store.getRecord(sessionId)!.lease.runtimeFence
      expect(env.adapter.permissionModeRequiresAcquisition(sessionId, 'ask')).toBe(false)
      expect(env.adapter.permissionModeRequiresAcquisition(sessionId, 'auto')).toBe(true)
      expect(
        await env.rig.send('second turn', undefined, { sessionId, fence: currentFence }).result
      ).toMatchObject({ ok: true })
      await eventually(() => expect(env.prompts).toEqual(['first turn', 'second turn']))
      expect(env.opens).toEqual([{ method: 'session/new', meta: { autoMode: false } }])
      expect(env.adapter.runningPermissionMode(sessionId)).toBe('ask')
    } finally {
      await env.dispose()
    }
  })

  it('reacquires a kept Grok Auto session through handover and reopens with _meta.autoMode: false on Ask', async () => {
    const env = await startGrokHostRig({
      version: '2.0.31',
      initializeResult: {
        protocolVersion: ACP_PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        _meta: { agentVersion: '2.0.31' }
      }
    })
    try {
      const fence = env.rig.store.getConversation(HOST_TEST_SESSION)!.currentFence
      await env.rig.store.replaceSessionOptions({
        sessionId: HOST_TEST_SESSION,
        fence,
        permissionMode: 'auto',
        now: HOST_TEST_NOW + 1
      })

      expect(await env.rig.send('first turn').result).toMatchObject({ ok: true })
      await eventually(() => expect(env.prompts).toEqual(['first turn']))
      expect(env.opens).toEqual([
        { method: 'session/new', meta: { autoMode: false } },
        { method: 'session/load', meta: { autoMode: true } }
      ])
      expect(env.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('auto')

      Object.assign(env.latestChild()!, { kept: { agentExited: false } })
      await env.rig.store.replaceSessionOptions({
        sessionId: HOST_TEST_SESSION,
        fence: env.rig.store.getConversation(HOST_TEST_SESSION)!.currentFence,
        permissionMode: 'ask',
        now: HOST_TEST_NOW + 2
      })
      await env.adapter.applyPermissionMode({
        sessionId: HOST_TEST_SESSION,
        fence: env.rig.store.getConversation(HOST_TEST_SESSION)!.currentFence,
        mode: 'ask'
      })
      expect(env.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('auto')
      expect(env.adapter.permissionModeRequiresAcquisition(HOST_TEST_SESSION, 'ask')).toBe(true)

      expect(await env.rig.send('second turn').result).toMatchObject({ ok: true })
      await eventually(() => expect(env.prompts).toEqual(['first turn', 'second turn']))
      expect(env.opens).toEqual([
        { method: 'session/new', meta: { autoMode: false } },
        { method: 'session/load', meta: { autoMode: true } },
        { method: 'session/load', meta: { autoMode: false } }
      ])
      expect(env.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('ask')
    } finally {
      await env.dispose()
    }
  })

  it('reacquires a Grok chat started in own and reopens with _meta.autoMode: false when switched to Ask', async () => {
    const sessionId = 'grok-own-to-ask'
    const env = await startGrokHostRig({
      version: '2.0.31',
      initializeResult: {
        protocolVersion: ACP_PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        _meta: { agentVersion: '2.0.31' }
      },
      secondarySessionId: sessionId
    })
    try {
      expect(
        await env.rig.host.create(
          QUEUED_RIG_CALLER,
          createTestParams(
            undefined,
            {
              provider: 'grok',
              agent: 'grok',
              accountHome: { variable: 'GROK_HOME', path: join(env.dataDirectory, '.grok') }
            },
            sessionId
          )
        )
      ).toMatchObject({ ok: true })
      const fence = env.rig.store.getRecord(sessionId)!.lease.runtimeFence
      await env.rig.store.replaceSessionOptions({
        sessionId,
        fence,
        permissionMode: 'own',
        now: HOST_TEST_NOW + 1
      })
      env.opens.length = 0

      expect(
        await env.rig.send('first turn', undefined, { sessionId, fence }).result
      ).toMatchObject({ ok: true })
      await eventually(() => expect(env.prompts).toEqual(['first turn']))
      expect(env.opens).toEqual([{ method: 'session/new', meta: undefined }])
      expect(env.adapter.runningPermissionMode(sessionId)).toBe('own')

      // Moving through Full access or directly to Ask must not mutate own in place.
      const activeFence = env.rig.store.getRecord(sessionId)!.lease.runtimeFence
      await env.adapter.applyPermissionMode({
        sessionId,
        fence: activeFence,
        mode: 'full-access'
      })
      expect(env.adapter.runningPermissionMode(sessionId)).toBe('own')

      await env.rig.store.replaceSessionOptions({
        sessionId,
        fence: activeFence,
        permissionMode: 'ask',
        now: HOST_TEST_NOW + 2
      })
      await env.adapter.applyPermissionMode({
        sessionId,
        fence: activeFence,
        mode: 'ask'
      })
      expect(env.adapter.runningPermissionMode(sessionId)).toBe('own')
      expect(env.adapter.permissionModeRequiresAcquisition(sessionId, 'ask')).toBe(true)

      expect(
        await env.rig.send('second turn', undefined, { sessionId, fence: activeFence }).result
      ).toMatchObject({ ok: true })
      await eventually(() => expect(env.prompts).toEqual(['first turn', 'second turn']))
      expect(env.opens).toEqual([
        { method: 'session/new', meta: undefined },
        { method: 'session/load', meta: { autoMode: false } }
      ])
      expect(env.adapter.runningPermissionMode(sessionId)).toBe('ask')
    } finally {
      await env.dispose()
    }
  })
})
