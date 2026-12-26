import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import { COMMAND_CODE_LAUNCH_SPEC } from '../../../command-code/command-code-acp-launch-spec'
import { COPILOT_LAUNCH_SPEC } from '../../../copilot/copilot-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../../hermes/hermes-acp-launch-spec'
import { agentCliInstallationProblemOf } from '../../../native-chat/agent-launch/agent-cli-installation-error'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { acpAnswersRequests } from '../../launch/acp-launch-permission-modes'
import { applyAcpPermissionModeWithDeferral } from '../../options/acp-deferred-permission-mode'
import {
  acpModeTakesLive,
  acpRunningPermission,
  type LivePermissionSession
} from '../../options/acp-live-permission-mode'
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
    sessionModes,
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
    sessionModes?: { currentModeId: string; availableModes: { id: string; name: string }[] }
    launchVersion?: string
    agentVersion?: string
    kept?: boolean
    allowAutoFallback?: boolean
  } = {}
) {
  const writes: { configId: string; value: string }[] = []
  const modeWrites: string[] = []
  const modeTimeouts: (number | null | undefined)[] = []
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
        ],
    ...(sessionModes ? { modes: sessionModes } : {})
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
    },
    setMode: async (
      modeId: string,
      _meta?: unknown,
      timeoutMs?: number | null,
      received?: (response: object) => void
    ) => {
      modeWrites.push(modeId)
      modeTimeouts.push(timeoutMs)
      if (failure) {
        throw failure
      }
      if (response.modes) {
        response.modes = { ...response.modes, currentModeId: modeId }
      }
      received?.({})
      return {}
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
    modeWrites,
    modeTimeouts,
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

  it('writes a session mode through set_mode and overrides a saved bypass default', async () => {
    expect(
      await openChat(false, 'bypass', {
        spec: COMMAND_CODE_LAUNCH_SPEC,
        wanted: 'ask',
        failure: null,
        omitPermissionConfigOption: true,
        sessionModes: {
          currentModeId: 'bypass',
          availableModes: [
            { id: 'default', name: 'Standard' },
            { id: 'auto-accept', name: 'Accept Edits' },
            { id: 'plan', name: 'Plan' },
            { id: 'dont-ask', name: "Don't Ask" },
            { id: 'bypass', name: 'Bypass Permissions' }
          ]
        }
      })
    ).toMatchObject({
      writes: [],
      modeWrites: ['default'],
      modeTimeouts: [30_000],
      error: OPENED,
      reported: 'ask',
      childPermission: 'ask'
    })
  })

  it('skips a session-mode write on a reopen already enforcing the wanted mode', async () => {
    expect(
      await openChat(true, 'default', {
        spec: COMMAND_CODE_LAUNCH_SPEC,
        wanted: 'ask',
        failure: null,
        omitPermissionConfigOption: true,
        sessionModes: {
          currentModeId: 'default',
          availableModes: [
            { id: 'default', name: 'Standard' },
            { id: 'bypass', name: 'Bypass Permissions' }
          ]
        }
      })
    ).toMatchObject({
      writes: [],
      modeWrites: [],
      modeTimeouts: [],
      error: OPENED,
      reported: 'ask',
      childPermission: 'ask'
    })
  })

  it('switches a session-mode agent live through set_mode', async () => {
    const modes = {
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Standard' },
        { id: 'bypass', name: 'Bypass Permissions' }
      ]
    }
    const options = new AcpStructuredOptions(COMMAND_CODE_LAUNCH_SPEC.dialect)
    options.adoptSession({ modes }, 'new')
    const modeWrites: string[] = []
    const modeTimeouts: (number | null | undefined)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the live write reads only kept and setMode on this branch.
    const connection = {
      kept: { agentExited: false },
      setMode: async (
        modeId: string,
        _meta?: unknown,
        timeoutMs?: number | null,
        received?: (response: object) => void
      ) => {
        modeWrites.push(modeId)
        modeTimeouts.push(timeoutMs)
        received?.({})
        return {}
      },
      setConfigOption: async () => {
        throw new Error('a session-mode chat never writes a mode config option')
      }
    } as unknown as LivePermissionSession['connection']
    const session: LivePermissionSession = {
      spec: COMMAND_CODE_LAUNCH_SPEC,
      connection,
      options,
      permissionModes: COMMAND_CODE_LAUNCH_SPEC.permissionModeConfig?.values,
      permission: 'ask',
      launchArgsGrantFullAccess: false
    }
    expect(acpModeTakesLive(session, 'full-access')).toBe(true)
    await applyAcpPermissionModeWithDeferral(session, 'full-access', { timeoutMs: 1_000 })
    expect(modeWrites).toEqual(['bypass'])
    expect(modeTimeouts).toEqual([1_000])
    expect(acpRunningPermission(session)).toBe('full-access')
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
})
