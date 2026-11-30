import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { HERMES_LAUNCH_SPEC } from '../../../hermes/hermes-acp-launch-spec'
import { KIMI_LAUNCH_SPEC } from '../../../kimi/kimi-acp-launch-spec'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { AcpAgentError } from '../../transport/acp-errors'
import { initializeAcpStructuredSession } from './acp-structured-handshake'

const BUSY = 'Mode changes apply when the session is idle; try again after this turn.'
const OPENED = 'opened past the mode write'

/** Opens a chat whose session reports `running` as its mode and refuses every mode write, as
 *  Hermes does mid-turn; the start ends with OPENED once it gets past the mode. */
async function openChat(
  reopen: boolean,
  running: string,
  spec: AcpLaunchSpec = HERMES_LAUNCH_SPEC
) {
  const writes: string[] = []
  const response = {
    configOptions: [
      {
        id: 'edit_approval_policy',
        name: 'Edits',
        category: 'mode',
        type: 'select',
        currentValue: running,
        options: []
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
    setConfigOption: async (_configId: string, value: string) => {
      writes.push(value)
      throw new AcpAgentError(-32603, BUSY)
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
  const child = {
    ended: false,
    closeRequested: false,
    journalClosed: null,
    connection,
    spec: launch.spec,
    permissionModes: spec.permissionModeConfig?.values
  }
  const input = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 1, permissionMode: 'ask' },
    signal: new AbortController().signal,
    deps: {
      mintLinkId: () => {
        throw new Error(OPENED)
      }
    },
    launch,
    connection,
    options: new AcpStructuredOptions(),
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
    (failure: unknown) => failure
  )
  return { writes, error: error instanceof Error ? error.message : error }
}

describe('a chat open while the agent runs a turn', () => {
  it('reopens a session already in the wanted mode without writing it', async () => {
    expect(await openChat(true, 'ask')).toEqual({ writes: [], error: OPENED })
  })

  it('still writes a mode the reopened session does not run', async () => {
    expect(await openChat(true, 'session')).toEqual({ writes: ['ask'], error: BUSY })
  })

  it('still writes the mode on a new session that already reports it', async () => {
    expect(await openChat(false, 'ask')).toEqual({ writes: ['ask'], error: BUSY })
  })

  it('still writes the mode on a reopen whose agent may report a mode it does not enforce', async () => {
    // Released Kimi Code reports 'default' on every reopen, whatever mode the session restored.
    expect(await openChat(true, 'default', KIMI_LAUNCH_SPEC)).toEqual({
      writes: ['default'],
      error: BUSY
    })
  })
})
