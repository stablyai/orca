import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../../hermes/hermes-acp-launch-spec'
import { KIMI_LAUNCH_SPEC } from '../../../kimi/kimi-acp-launch-spec'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { AcpAgentError } from '../../transport/acp-errors'
import { acpReopenTakeover } from './acp-session-reopen-failure'
import { acpStartFailure } from './acp-startup-outcome'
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
    modeOptions = []
  }: {
    spec?: AcpLaunchSpec
    wanted?: AgentChatPermissionChoice
    failure?: Error | null
    modeOptions?: { value: string; name: string }[]
  } = {}
) {
  const writes: string[] = []
  const response = {
    configOptions: [
      {
        id: spec.agent === 'antigravity' ? 'mode' : 'edit_approval_policy',
        name: 'Edits',
        category: 'mode',
        type: 'select',
        currentValue: running,
        options: modeOptions
      }
    ]
  }
  const connection = {
    exited: false,
    closed: false,
    stderrTail: () => '',
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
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
      writes.push(value)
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
    resume: reopen
      ? { sessionId: 'hermes-1', key: 'k', mayBeUnsaved: async () => false, lossKeys: [] }
      : undefined
  }
  const lane = {
    dispose: () => {},
    apply: () => {},
    translator: { finishLoad: () => {}, contextModels: () => [] }
  }
  const options = new AcpStructuredOptions()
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
    writes,
    error: error instanceof Error ? error.message : error,
    ...(error instanceof AgentSessionAcquisitionRefusal ? { refusalReason: error.reason } : {}),
    reported: options.reportedPermissionMode(child.permissionModes),
    childPermission: child.permission
  }
}

describe('a chat open while the agent runs a turn', () => {
  it('reopens a session already in the wanted mode without writing it', async () => {
    expect(await openChat(true, 'ask')).toMatchObject({
      writes: [],
      error: OPENED,
      reported: 'ask',
      childPermission: 'ask'
    })
  })

  it('attaches under the enforced mode when a Hermes reopen gets a mid-turn busy refusal (stricter wanted)', async () => {
    expect(await openChat(true, 'session', { wanted: 'ask' })).toEqual({
      writes: ['ask'],
      error: OPENED,
      reported: 'full-access',
      childPermission: 'ask'
    })
  })

  it('never elevates command auto-approval when a Hermes reopen defers full-access mid-turn', async () => {
    expect(await openChat(true, 'ask', { wanted: 'full-access' })).toEqual({
      writes: ['session'],
      error: OPENED,
      reported: 'ask',
      childPermission: 'ask'
    })
  })

  it('still fails startup on a non-busy mode error during Hermes reopen', async () => {
    const failure = new AcpAgentError(-32602, 'invalid_params')
    expect(await openChat(true, 'session', { wanted: 'ask', failure })).toMatchObject({
      writes: ['ask'],
      error: 'invalid_params'
    })
  })

  it('still writes and fails on a new session that gets a busy error', async () => {
    expect(await openChat(false, 'ask')).toMatchObject({ writes: ['ask'], error: BUSY })
  })

  it('still writes and fails on a reopen whose agent may report a mode it does not enforce', async () => {
    // Released Kimi Code reports 'default' on every reopen, whatever mode the session restored.
    expect(await openChat(true, 'default', { spec: KIMI_LAUNCH_SPEC })).toMatchObject({
      writes: ['default'],
      error: BUSY
    })
  })

  it('treats Hermes busy-session refusals as temporary rather than permanent or session-replacing', async () => {
    const busy = new AcpAgentError(-32603, BUSY)
    expect(acpStartFailure(busy).retry).toBe('safe')
    const sessionBusy = new AcpAgentError(-32603, 'session_busy')
    expect(acpStartFailure(sessionBusy).retry).toBe('safe')
    await expect(
      acpReopenTakeover(
        sessionBusy,
        { sessionId: 'hermes-1', key: 'k', mayBeUnsaved: async () => false, lossKeys: [] },
        { over: false, now: 1, warn: () => {} }
      )
    ).rejects.toThrow('session_busy')
  })

  it('refuses Antigravity auto handshake before writing when agy omits auto from its mode choices', async () => {
    const result = await openChat(false, 'default', {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      wanted: 'auto',
      failure: null,
      modeOptions: [
        { value: 'default', name: 'Default' },
        { value: 'accept-edits', name: 'Accept edits' },
        { value: 'plan', name: 'Plan' }
      ]
    })
    expect(result).toMatchObject({
      writes: [],
      refusalReason: 'autoPermissionUnavailable'
    })
  })

  it('applies and confirms Antigravity auto mode when agy offers auto', async () => {
    const result = await openChat(false, 'default', {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      wanted: 'auto',
      failure: null,
      modeOptions: [
        { value: 'default', name: 'Default' },
        { value: 'accept-edits', name: 'Accept edits' },
        { value: 'auto', name: 'Auto' },
        { value: 'plan', name: 'Plan' }
      ]
    })
    expect(result).toMatchObject({
      writes: ['auto'],
      error: OPENED,
      reported: 'auto',
      childPermission: 'auto'
    })
  })
})
