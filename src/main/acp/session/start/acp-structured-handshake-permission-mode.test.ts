import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import { COPILOT_LAUNCH_SPEC } from '../../../copilot/copilot-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../../hermes/hermes-acp-launch-spec'
import { agentCliInstallationProblemOf } from '../../../native-chat/agent-launch/agent-cli-installation-error'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { acpAnswersRequests } from '../../launch/acp-launch-permission-modes'
import { buildCustomAcpLaunchSpec } from '../../launch/custom-acp-launch-spec'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { AcpAgentError } from '../../transport/acp-errors'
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
    kept = false,
    allowAutoFallback = false
  }: {
    spec?: AcpLaunchSpec
    wanted?: AgentChatPermissionChoice
    failure?: Error | null
    modeOptions?: { value: string; name: string }[]
    omitPermissionConfigOption?: boolean
    launchVersion?: string
    agentVersion?: string
    kept?: boolean
    allowAutoFallback?: boolean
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
      ...(agentVersion ? { agentInfo: { name: spec.agent, version: agentVersion } } : {})
    }),
    requestExtension: async () => {
      throw new AcpAgentError(-32601, 'Method not found')
    },
    start: async (params: { sessionId?: string }, accept: (started: unknown) => void) => {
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
    ...(launchVersion ? { version: launchVersion } : {}),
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
})
