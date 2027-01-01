import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  acpAutoVersionFallbackAllowed,
  GROK_LAUNCH_SPEC
} from '../../../agent-acp/acp-launch-registry'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import { COPILOT_LAUNCH_SPEC } from '../../../copilot/copilot-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../../hermes/hermes-acp-launch-spec'
import { agentCliInstallationProblemOf } from '../../../native-chat/agent-launch/agent-cli-installation-error'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { isPlainRecord } from '#shared/validation/plain-record'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ACP_PROTOCOL_VERSION } from '../../generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { acpAnswersRequests } from '../../launch/acp-launch-permission-modes'
import { resolveAcpVersionedSpec } from '../../launch/acp-launch-version'
import { buildCustomAcpLaunchSpec } from '../../launch/custom-acp-launch-spec'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'
import { AcpAgentError } from '../../transport/acp-errors'
import { acpStructuredAgentDefinition } from '../acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../acp-structured-session-adapter'
import {
  isAcpPermissionModeRefusedByPolicy,
  type AcpStructuredChild
} from '../children/acp-structured-child'
import { initializeAcpStructuredSession } from './acp-structured-handshake'

const BUSY = 'Mode changes apply when the session is idle; try again after this turn.'
const OPENED = 'opened past the mode write'

/** Opens a chat whose session reports `running` as its mode and answers mode writes with `reply`,
 *  ending with OPENED once it gets past the mode write. */
async function openChat(
  reopen: boolean,
  running: string,
  {
    spec = HERMES_LAUNCH_SPEC,
    wanted = 'ask',
    failure = new AcpAgentError(-32603, BUSY),
    modeOptions = [],
    omitPermissionConfigOption = false,
    launchVersion,
    agentVersion,
    initializeMeta,
    sessionMeta,
    fullAccess = false,
    kept = false,
    allowAutoFallback = false,
    onStart
  }: {
    spec?: AcpLaunchSpec
    wanted?: AgentChatPermissionChoice
    failure?: Error | null
    modeOptions?: { value: string; name: string }[]
    omitPermissionConfigOption?: boolean
    launchVersion?: string
    agentVersion?: string
    initializeMeta?: Record<string, unknown>
    sessionMeta?: Record<string, unknown>
    fullAccess?: boolean
    kept?: boolean
    allowAutoFallback?: boolean
    onStart?: (params: { sessionId?: string; _meta?: Record<string, unknown> }) => void
  } = {}
) {
  const writes: { configId: string; value: string }[] = []
  const permissionCategory = spec.dialect.permissionConfig?.category ?? 'mode'
  const permissionId =
    spec.dialect.permissionConfig?.defaultId ??
    (spec.agent === 'antigravity' ? 'mode' : 'edit_approval_policy')
  const response = {
    ...(spec.dialect.needsModelList
      ? {
          models: {
            currentModelId: 'gemini-4-neon-high',
            availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
          }
        }
      : {}),
    configOptions: omitPermissionConfigOption
      ? []
      : [
          {
            id: permissionId,
            name: 'Permissions',
            category: permissionCategory,
            type: 'select' as const,
            currentValue: running,
            options: modeOptions
          }
        ]
  }
  const connection = {
    exited: false,
    closed: false,
    ...(kept ? { kept: { agentExited: false } } : {}),
    stderrTail: () => '',
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      ...(agentVersion ? { agentInfo: { name: spec.agent, version: agentVersion } } : {}),
      ...(initializeMeta ? { _meta: initializeMeta } : {})
    }),
    requestExtension: async () => {
      throw new AcpAgentError(-32601, 'Method not found')
    },
    start: async (
      params: { sessionId?: string; _meta?: Record<string, unknown> },
      accept: (started: unknown) => void
    ) => {
      onStart?.(params)
      const started = { kind: params.sessionId ? 'load' : 'new', sessionId: 'hermes-1', response }
      accept(started)
      return started
    },
    setConfigOption: async (
      configId: string,
      value: string,
      _meta?: unknown,
      received?: (reply: { configOptions: typeof response.configOptions }) => void
    ) => {
      writes.push({ configId, value })
      if (failure) {
        throw failure
      }
      const reply = {
        configOptions: response.configOptions.map((option) =>
          option.id === configId ? { ...option, currentValue: value } : option
        )
      }
      received?.(reply)
      return reply
    }
  }
  const launch = {
    spec,
    cwd: tmpdir(),
    env: {},
    fullAccess,
    ...(launchVersion ? { version: launchVersion } : {}),
    ...(sessionMeta ? { sessionMeta } : {}),
    resume: reopen
      ? { sessionId: 'hermes-1', key: 'k', mayBeUnsaved: async () => false, lossKeys: [] }
      : undefined
  }
  const lane = {
    dispose: () => {},
    apply: () => {},
    translator: { finishLoad: () => {}, contextModels: () => [] }
  }
  const options = new AcpStructuredOptions(spec.dialect)
  const child = {
    ended: false,
    closeRequested: false,
    journalClosed: null,
    connection,
    spec: launch.spec,
    options,
    permission: wanted,
    permissionModes: spec.permissionModeConfig?.values
  }
  const input = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 1, permissionMode: wanted },
    signal: new AbortController().signal,
    allowAutoFallback,
    deps: {
      mintLinkId: () => {
        throw new Error(OPENED)
      }
    },
    launch,
    connection,
    options,
    child,
    abandoned: () => false,
    lanes: { create: () => lane, clear: () => {}, finishLoad: () => null }
  }
  const started = initializeAcpStructuredSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start ends at the link mint, so only the members above are read.
    input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
  )
  const error = await started.then(
    () => null,
    (caught: unknown) => caught
  )
  return {
    writes: writes.map((entry) => entry.value),
    ...(spec.dialect.permissionConfig
      ? { writeConfigIds: writes.map((entry) => entry.configId) }
      : {}),
    error: error instanceof Error ? error.message : error,
    ...(error instanceof AgentSessionAcquisitionRefusal ? { refusalReason: error.reason } : {}),
    ...(agentCliInstallationProblemOf(error)
      ? { installProblem: agentCliInstallationProblemOf(error) }
      : {}),
    reported: options.reportedPermissionMode(child.permissionModes),
    childPermission: child.permission,
    answersRequests: acpAnswersRequests(child.spec),
    refusedAutoByPolicy: isAcpPermissionModeRefusedByPolicy(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: predicate reads lane, turns, spec, options, permissionModes, and autoUnavailableByPolicy.
      { ...child, lane, turns: {} } as unknown as AcpStructuredChild,
      'auto'
    )
  }
}

describe('a chat open while the agent runs a turn', () => {
  it('never elevates command auto-approval when a Hermes reopen defers full-access mid-turn', async () => {
    expect(await openChat(true, 'ask', { wanted: 'full-access' })).toMatchObject({
      writes: ['session'],
      error: OPENED,
      reported: 'ask',
      childPermission: 'ask'
    })
  })

  it('refuses Antigravity auto handshake before writing when agy omits auto from its mode choices, and falls back to Ask in place when first-start fallback is allowed', async () => {
    const modeOptions = [
      { value: 'default', name: 'Default' },
      { value: 'accept-edits', name: 'Accept edits' },
      { value: 'plan', name: 'Plan' }
    ]
    expect(
      await openChat(false, 'default', {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        wanted: 'auto',
        failure: null,
        modeOptions
      })
    ).toMatchObject({
      writes: [],
      refusalReason: 'autoPermissionUnavailable'
    })
    expect(
      await openChat(false, 'default', {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        wanted: 'auto',
        failure: null,
        modeOptions,
        allowAutoFallback: true
      })
    ).toMatchObject({
      writes: ['default'],
      error: OPENED,
      reported: 'ask',
      childPermission: 'ask',
      refusedAutoByPolicy: true
    })
  })

  it('refuses Copilot auto when policy omits Assisted and fails closed when policy blocks Allow All', async () => {
    expect(
      await openChat(false, 'off', {
        spec: COPILOT_LAUNCH_SPEC,
        wanted: 'auto',
        failure: null,
        modeOptions: [
          { value: 'off', name: 'Manual' },
          { value: 'on', name: 'Allow All' }
        ]
      })
    ).toMatchObject({
      writes: [],
      refusalReason: 'autoPermissionUnavailable'
    })
    const policyBlocked = new AcpAgentError(-32603, 'Internal error', {
      details: 'Permission mode change was blocked by policy.'
    })
    expect(
      await openChat(false, 'off', {
        spec: COPILOT_LAUNCH_SPEC,
        wanted: 'full-access',
        failure: policyBlocked,
        modeOptions: [
          { value: 'off', name: 'Manual' },
          { value: 'auto', name: 'Assisted' },
          { value: 'on', name: 'Allow All' }
        ]
      })
    ).toMatchObject({
      writes: ['on'],
      writeConfigIds: ['allow_all'],
      error: 'Internal error'
    })
  })

  it('matches an uncategorized custom ACP permission selector by configured values and retries session_busy', async () => {
    const spec = buildCustomAcpLaunchSpec({
      id: 'custom-strict',
      name: 'Custom Strict',
      command: 'custom-strict',
      args: ['acp'],
      permissionModes: {
        ask: 'ask_always',
        auto: 'ask_risky',
        'full-access': 'always_allow'
      }
    })
    const writes: { configId: string; value: string }[] = []
    const configOptions = [
      {
        id: 'model',
        name: 'Model',
        category: 'model' as const,
        type: 'select' as const,
        currentValue: 'm1',
        options: [{ value: 'm1', name: 'Model 1' }]
      },
      {
        id: '_permissions',
        name: 'Permissions',
        type: 'select' as const,
        currentValue: 'ask_always',
        options: [
          { value: 'ask_always', name: 'Ask Always' },
          { value: 'ask_risky', name: 'Ask Risky' },
          { value: 'always_allow', name: 'Always Allow' }
        ]
      }
    ]
    const connection = {
      exited: false,
      closed: false,
      stderrTail: () => '',
      initialize: async () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
      requestExtension: async () => {
        throw new AcpAgentError(-32601, 'Method not found')
      },
      start: async (_params: unknown, accept: (started: unknown) => void) => {
        const started = { kind: 'new', sessionId: 'custom-1', response: { configOptions } }
        accept(started)
        return started
      },
      setConfigOption: async (
        configId: string,
        value: string,
        _meta?: unknown,
        received?: (reply: { configOptions: typeof configOptions }) => void
      ) => {
        writes.push({ configId, value })
        if (writes.length === 1) {
          throw new AcpAgentError(-32901, 'The session is busy.', { reason: 'session_busy' })
        }
        const reply = {
          configOptions: configOptions.map((option) =>
            option.id === configId ? { ...option, currentValue: value } : option
          )
        }
        received?.(reply)
        return reply
      }
    }
    const lane = {
      dispose: () => {},
      apply: () => {},
      translator: { finishLoad: () => {}, contextModels: () => [] }
    }
    const options = new AcpStructuredOptions(spec.dialect)
    const child = {
      ended: false,
      closeRequested: false,
      journalClosed: null,
      connection,
      spec,
      options,
      permission: 'full-access' as const,
      permissionModes: spec.permissionModeConfig?.values
    }
    const pending = initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start ends at mintLinkId, reading only the members above.
      {
        acquire: {
          identity: { sessionId: 'chat-custom' },
          fence: 1,
          permissionMode: 'full-access'
        },
        signal: new AbortController().signal,
        deps: {
          mintLinkId: () => {
            throw new Error(OPENED)
          }
        },
        launch: { spec, cwd: tmpdir(), env: {} },
        connection,
        options,
        child,
        abandoned: () => false,
        lanes: { create: () => lane, clear: () => {}, finishLoad: () => null }
      } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
    const settled = pending.then(
      () => null,
      (error: unknown) => (error instanceof Error ? error.message : error)
    )
    expect(await settled).toBe(OPENED)
    expect(writes).toEqual([
      { configId: '_permissions', value: 'always_allow' },
      { configId: '_permissions', value: 'always_allow' }
    ])
    expect(options.reportedPermissionMode(child.permissionModes)).toBe('full-access')

    // Two uncategorized selects offering the same values stay ambiguous and fall back to 'mode'.
    const ambiguous = new AcpStructuredOptions(spec.dialect)
    ambiguous.adoptSession({
      configOptions: [
        {
          id: 'first',
          name: 'First',
          type: 'select',
          currentValue: 'ask_always',
          options: [
            { value: 'ask_always', name: 'Ask' },
            { value: 'always_allow', name: 'Allow' }
          ]
        },
        {
          id: 'second',
          name: 'Second',
          type: 'select',
          currentValue: 'ask_always',
          options: [
            { value: 'ask_always', name: 'Ask' },
            { value: 'always_allow', name: 'Allow' }
          ]
        }
      ]
    })
    expect(ambiguous.permissionConfigId({ ask: 'ask_always', 'full-access': 'always_allow' })).toBe(
      'mode'
    )

    // An uncategorized `mode` select follows a mode the agent switched to itself.
    const switched = new AcpStructuredOptions(spec.dialect)
    switched.adoptSession({
      configOptions: [{ ...configOptions[1]!, id: 'mode' }]
    })
    switched.adoptCurrentMode('always_allow', child.permissionModes)
    expect(switched.reportedPermissionMode(child.permissionModes)).toBe('full-access')

    // A separate permission select ignores an interaction mode that shares one of its values.
    const separate = new AcpStructuredOptions(spec.dialect)
    separate.adoptSession({
      configOptions: [{ ...configOptions[1]!, currentValue: 'always_allow' }]
    })
    separate.adoptCurrentMode('ask_always', child.permissionModes)
    expect(separate.reportedPermissionMode(child.permissionModes)).toBe('full-access')

    // One shared value must not make an unrelated select report the chat's permission.
    const unrelated = new AcpStructuredOptions(spec.dialect)
    unrelated.adoptSession({
      configOptions: [
        {
          id: 'theme',
          name: 'Theme',
          type: 'select',
          currentValue: 'default',
          options: [{ value: 'default', name: 'Default' }]
        }
      ]
    })
    expect(unrelated.reportedPermissionMode({ ask: 'default', auto: 'auto' })).toBeNull()
  })

  it('sends Grok _meta.autoMode on new and reopened sessions while leaving explicit own untouched', async () => {
    const captureMeta = async (
      reopen: boolean,
      wanted: AgentChatPermissionChoice,
      extra: {
        initializeMeta?: Record<string, unknown>
        launchVersion?: string
        sessionMeta?: Record<string, unknown>
        fullAccess?: boolean
      } = {}
    ) => {
      let startMeta: Record<string, unknown> | undefined
      const result = await openChat(reopen, 'default', {
        spec: GROK_LAUNCH_SPEC,
        wanted,
        failure: null,
        omitPermissionConfigOption: true,
        initializeMeta: { agentVersion: '2.0.31' },
        ...extra,
        onStart: (params) => {
          startMeta = params._meta
        }
      })
      return { result, startMeta }
    }

    // Real Grok reports its version in initialize._meta.agentVersion (no agentInfo); Auto merges with standing instructions.
    const autoNew = await captureMeta(false, 'auto', { sessionMeta: { rules: 'Stay concise.' } })
    expect(autoNew.result.error).toBe(OPENED)
    expect(autoNew.startMeta).toEqual({ autoMode: true, rules: 'Stay concise.' })

    const autoReopen = await captureMeta(true, 'auto')
    expect(autoReopen.result.error).toBe(OPENED)
    expect(autoReopen.startMeta).toEqual({ autoMode: true })

    const askReopen = await captureMeta(true, 'ask')
    expect(askReopen.result.error).toBe(OPENED)
    expect(askReopen.startMeta).toEqual({ autoMode: false })

    const fullAccessNew = await captureMeta(false, 'full-access', { fullAccess: true })
    expect(fullAccessNew.result.error).toBe(OPENED)
    expect(fullAccessNew.startMeta).toEqual({ autoMode: false })

    // Explicit `own` leaves Grok's own default untouched without writing autoMode.
    const ownNew = await captureMeta(false, 'own')
    expect(ownNew.result.error).toBe(OPENED)
    expect(ownNew.startMeta).toBeUndefined()

    // Older Grok CLIs (< 2.0.25) keep working in Ask without receiving _meta.autoMode.
    const oldAsk = await captureMeta(false, 'ask', { initializeMeta: { agentVersion: '2.0.24' } })
    expect(oldAsk.result.error).toBe(OPENED)
    expect(oldAsk.startMeta).toBeUndefined()
  })

  it('gates Grok ACP Auto on version 2.0.25+ pre-launch and at handshake, failing closed on unknown versions', async () => {
    // Pre-launch version resolution must probe Grok even with wantVersion=false and refuse 2.0.24 for Auto.
    let probed = 0
    await expect(
      resolveAcpVersionedSpec(
        { spec: GROK_LAUNCH_SPEC, command: 'grok', prefixArgs: [], env: {} },
        { permissionMode: 'auto', readOnly: false, toolFree: false },
        { cwd: tmpdir(), chat: 'grok-old', wantVersion: false },
        async () => {
          probed += 1
          return { version: '2.0.24' }
        }
      )
    ).rejects.toMatchObject({
      installation: { agent: 'grok', installedVersion: '2.0.24', minimumVersion: '2.0.25' }
    })
    expect(probed).toBe(1)
    expect(acpAutoVersionFallbackAllowed('grok', '2.0.24', '2.0.25')).toBe(true)

    // Older Grok in Ask strips sessionAutoPermission instead of failing launch.
    const askOld = await resolveAcpVersionedSpec(
      { spec: GROK_LAUNCH_SPEC, command: 'grok', prefixArgs: [], env: {} },
      { permissionMode: 'ask', readOnly: false, toolFree: false },
      { cwd: tmpdir(), chat: 'grok-old-ask', wantVersion: false },
      async () => ({ version: '2.0.24' })
    )
    expect(askOld.spec.sessionAutoPermission).toBeUndefined()

    // Handshake catches < 2.0.25 via initialize._meta.agentVersion when pre-launch version was absent.
    expect(
      await openChat(false, 'default', {
        spec: GROK_LAUNCH_SPEC,
        wanted: 'auto',
        failure: null,
        omitPermissionConfigOption: true,
        initializeMeta: { agentVersion: '2.0.24' }
      })
    ).toMatchObject({
      installProblem: { agent: 'grok', installedVersion: '2.0.24', minimumVersion: '2.0.25' }
    })

    // Unknown version refuses Auto when fallback is disallowed and falls back in-place to Ask on first start.
    expect(
      await openChat(false, 'default', {
        spec: GROK_LAUNCH_SPEC,
        wanted: 'auto',
        failure: null,
        omitPermissionConfigOption: true
      })
    ).toMatchObject({
      refusalReason: 'autoPermissionUnavailable'
    })

    let fallbackMeta: Record<string, unknown> | undefined
    expect(
      await openChat(false, 'default', {
        spec: GROK_LAUNCH_SPEC,
        wanted: 'auto',
        failure: null,
        omitPermissionConfigOption: true,
        allowAutoFallback: true,
        onStart: (params) => {
          fallbackMeta = params._meta
        }
      })
    ).toMatchObject({
      error: OPENED,
      childPermission: 'ask',
      reported: 'ask',
      refusedAutoByPolicy: true
    })
    expect(fallbackMeta).toBeUndefined()
  })

  it('reacquires a kept Grok Auto session through handover and reopens with _meta.autoMode: false on Ask', async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-grok-auto-handover-'))
    const opens: { method: string; meta: unknown }[] = []
    const prompts: string[] = []
    let latestChild: FakeAcpChild | undefined
    let providerSessionId: string | undefined

    const buildLaunch = async (permissionMode?: AgentChatPermissionChoice) => ({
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
      version: '2.0.31',
      resume: providerSessionId
        ? {
            sessionId: providerSessionId,
            key: 'k',
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        : null
    })

    const adapter = new AcpStructuredSessionAdapter({
      spec: GROK_LAUNCH_SPEC,
      dataDirectory,
      logger: createStructuredAgentSessionLogger(),
      readProcessStartTime: async () => 1,
      resolveLaunch: ({ permissionMode }) => buildLaunch(permissionMode),
      readLaunch: () => buildLaunch(),
      connect: (spawn, options) => {
        const child = new FakeAcpChild(spawn, options)
        latestChild = child
        child.agent.on('initialize', (frame) =>
          child.agent.reply(frame, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: { loadSession: true },
            _meta: { agentVersion: '2.0.31' }
          })
        )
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
          providerSessionId = 'grok-session-1'
          child.agent.reply(frame, { sessionId: providerSessionId })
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
    try {
      const fence = rig.store.getConversation(HOST_TEST_SESSION)!.currentFence
      await rig.store.replaceSessionOptions({
        sessionId: HOST_TEST_SESSION,
        fence,
        permissionMode: 'auto',
        now: HOST_TEST_NOW + 1
      })

      expect(await rig.send('first turn').result).toMatchObject({ ok: true })
      await eventually(() => expect(prompts).toEqual(['first turn']))
      expect(opens).toEqual([
        { method: 'session/new', meta: { autoMode: false } },
        { method: 'session/load', meta: { autoMode: true } }
      ])
      expect(adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('auto')

      // Simulate a kept Grok process, switch to Ask, and verify live switch is refused so handover reopens with autoMode: false.
      Object.assign(latestChild!, { kept: { agentExited: false } })
      await rig.store.replaceSessionOptions({
        sessionId: HOST_TEST_SESSION,
        fence: rig.store.getConversation(HOST_TEST_SESSION)!.currentFence,
        permissionMode: 'ask',
        now: HOST_TEST_NOW + 2
      })
      await adapter.applyPermissionMode({
        sessionId: HOST_TEST_SESSION,
        fence: rig.store.getConversation(HOST_TEST_SESSION)!.currentFence,
        mode: 'ask'
      })
      expect(adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('auto')
      expect(adapter.permissionModeRequiresAcquisition(HOST_TEST_SESSION, 'ask')).toBe(true)

      expect(await rig.send('second turn').result).toMatchObject({ ok: true })
      await eventually(() => expect(prompts).toEqual(['first turn', 'second turn']))
      expect(opens).toEqual([
        { method: 'session/new', meta: { autoMode: false } },
        { method: 'session/load', meta: { autoMode: true } },
        { method: 'session/load', meta: { autoMode: false } }
      ])
      expect(adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('ask')
    } finally {
      await rig.dispose()
      await adapter.closeAll()
      await rm(dataDirectory, { recursive: true, force: true })
    }
  })
})
