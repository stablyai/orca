import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { initializeAcpStructuredSession } from '../session/start/acp-structured-handshake'
import { AcpAuthRequiredError } from '../transport/acp-errors'

const LINKED = 'the replacement was linked'

/** Reopens a chat set to `picked` whose session/load fails with `details` while session/new lists `listed`. */
async function reopen(details: string, listed: string[], picked?: string) {
  const spec = acpLaunchSpecFor('omp')!
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } }
    })
  )
  agent.on('session/load', (frame) => agent.fail(frame, -32603, 'Internal error', { details }))
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: 'replacement',
      configOptions: listed.length
        ? [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: listed[0],
              options: listed.map((value) => ({ value, name: value }))
            }
          ]
        : []
    })
  )
  agent.on('session/close', (frame) => agent.reply(frame, {}))
  const cwd = tmpdir()
  const connection = new FakeAcpChild({ command: 'omp', args: [], cwd, env: {} }, {}, agent)
  const options = new AcpStructuredOptions(spec.dialect)
  const lane = {
    dispose: () => {},
    apply: () => {},
    translator: { finishLoad: () => {}, contextModels: () => [] }
  }
  const input = {
    acquire: {
      identity: { sessionId: 'chat-1' },
      fence: 1,
      permissionMode: 'own',
      ...(picked ? { options: { model: picked } } : {})
    },
    signal: new AbortController().signal,
    deps: {
      mintLinkId: () => {
        throw new Error(LINKED)
      }
    },
    launch: {
      spec,
      cwd,
      env: {},
      resume: { sessionId: 'saved', key: 'k', mayBeUnsaved: async () => false, lossKeys: [] }
    },
    connection,
    options,
    child: { ended: false, closeRequested: false, journalClosed: null, connection, spec, options },
    abandoned: () => false,
    lanes: { create: () => lane, clear: () => {}, finishLoad: () => null }
  }
  try {
    const error = await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start ends at the link mint, so only the members above are read.
      input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    ).then(
      () => null,
      (caught: unknown) => caught
    )
    const closed = agent.frames.some(({ method }) => method === 'session/close')
    if (error instanceof AcpAuthRequiredError) {
      return { outcome: 'signed out', closed }
    }
    return {
      outcome:
        error instanceof AgentSessionStartFailure
          ? 'kept'
          : error instanceof Error
            ? error.message
            : error,
      closed
    }
  } finally {
    agent.close()
  }
}

it('replaces a saved session whose model cannot be restored only when that model is gone', async () => {
  const refusal = 'Could not restore model anthropic/claude-opus-5-5'
  const signedOut = { outcome: 'signed out', closed: true }
  const kept = { outcome: 'kept', closed: true }
  const replaced = { outcome: LINKED, closed: false }

  expect(await reopen(refusal, ['openai/gpt-5'])).toEqual(signedOut)
  expect(await reopen(refusal, [])).toEqual(signedOut)
  expect(await reopen(refusal, ['openai/gpt-5'], 'anthropic/claude-opus-5-5')).toEqual(signedOut)
  expect(await reopen(refusal, [], 'openai/gpt-5')).toEqual(signedOut)
  expect(await reopen(refusal, ['openai/gpt-5'], 'openai/gpt-5')).toEqual(replaced)
  expect(await reopen(refusal, ['anthropic/claude-opus-5-5'])).toEqual(kept)
  expect(await reopen(`${refusal}@host:high`, ['anthropic/claude-opus-5-5'])).toEqual(kept)

  expect(await reopen(refusal, ['anthropic/claude-sonnet-5'])).toEqual(replaced)
  expect(await reopen(`${refusal}:free`, ['anthropic/claude-opus-5-5'])).toEqual(replaced)
  expect(await reopen('session file is corrupt', ['openai/gpt-5'])).toEqual(replaced)
})
