import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { initializeAcpStructuredSession } from '../session/start/acp-structured-handshake'

/** Reopens a chat whose saved model cannot be restored while a new session lists `listed`. */
async function reopen(savedModel: string, listed: string[], picked?: string): Promise<unknown> {
  const spec = acpLaunchSpecFor('omp')!
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (frame) =>
    agent.reply(frame, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
  )
  agent.on('session/load', (frame) =>
    agent.fail(frame, -32603, 'Internal error', {
      details: `Could not restore model ${savedModel}`
    })
  )
  const model = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: listed[0],
    options: listed.map((value) => ({ value, name: value }))
  }
  agent.on('session/new', (frame) =>
    agent.reply(frame, { sessionId: 'replacement', configOptions: listed.length ? [model] : [] })
  )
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
      permissionMode: 'own',
      options: picked ? { model: picked } : undefined
    },
    signal: new AbortController().signal,
    deps: {
      mintLinkId: () => {
        throw new Error('the replacement was linked')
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
  return initializeAcpStructuredSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start ends at the link mint, so only the members above are read.
    input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
  ).finally(() => agent.close())
}

it('keeps the saved session while its model may work again', async () => {
  const saved = 'anthropic/claude-opus-5-5'
  const signedOut = { name: 'AcpAuthRequiredError' }
  const kept = { name: 'AgentSessionStartFailure' }

  await expect(reopen(saved, ['openai/gpt-5'])).rejects.toMatchObject(signedOut)
  await expect(reopen(saved, [], 'openai/gpt-5')).rejects.toMatchObject(signedOut)
  await expect(reopen(saved, ['openai/gpt-5'], saved)).rejects.toMatchObject(signedOut)
  await expect(reopen(`${saved}@host:high`, [saved])).rejects.toMatchObject(kept)
})
