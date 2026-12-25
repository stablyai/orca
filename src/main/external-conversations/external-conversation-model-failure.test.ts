// "Can't use this chat's model" goes to a chat app only when the agent says the model is gone; other
// failures of the same kind keep the general sentence.
import { expect, it } from 'vitest'
import { connectorFailureSentence } from '../../shared/connectors/connector-failure-copy'
import { readAgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { ClaudeAssistantFailures } from '../claude/structured/journal/claude-assistant-failures'
import { CODEX_JOURNAL_ADMITTED } from '../codex/structured/journal/codex-structured-journal-contracts'
import { CodexTurnFailures } from '../codex/structured/journal/codex-turn-failures'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../antigravity/antigravity-acp-launch-spec'
import { OMP_ACP_DIALECT } from '../acp/acp-dialects/omp-dialect'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { restoreReplacementModel } from '../acp/options/acp-new-session-model'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { AcpModelCommandRefusedError } from '../acp/turns/acp-model-command'
import { applyAcpMessageOptions } from '../acp/turns/acp-message-execution-options'
import { AgentSessionStartFailure } from '../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { isAgentSessionOptionRejectedError } from '../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { connectorFailure } from './external-conversation-failure'

const told = (saved: unknown, agent: string) =>
  connectorFailureSentence(
    // Through JSON, as the chat's row keeps it.
    connectorFailure(readAgentSessionFailureFact(JSON.parse(JSON.stringify(saved))), agent),
    { botName: 'Scout' },
    0
  )

async function ompSays(reply: string): Promise<unknown> {
  const parsed = OMP_ACP_DIALECT.modelCommand!.reply(reply)
  if ('applied' in parsed) {
    throw new Error('expected a refusal')
  }
  const session = {
    spec: acpLaunchSpecFor('omp')!,
    options: new AcpStructuredOptions(OMP_ACP_DIALECT),
    connection: { initialize: async () => ({}) }
  }
  const error: unknown = await applyAcpMessageOptions(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members a refused model command reads.
    session as unknown as Parameters<typeof applyAcpMessageOptions>[0],
    { model: 'provider/picked' },
    async () => {},
    () => true,
    undefined,
    async () => {
      throw new AcpModelCommandRefusedError(parsed)
    }
  ).catch((caught: unknown) => caught)
  return isAgentSessionOptionRejectedError(error) ? error.rejection : error
}

it.each([
  [
    'Unknown model: provider/picked',
    'OMP can’t use this chat’s model, so Scout stopped. The bot’s owner can pick another model in Orca.'
  ],
  ['', 'OMP ran into an error, so Scout stopped. Send again to retry.'],
  [
    'Failed to set model: disk full',
    'OMP ran into an error, so Scout stopped. Send again to retry.'
  ],
  ['x'.repeat(100_000), 'OMP ran into an error, so Scout stopped. Send again to retry.']
])('OMP answering its model command with "%.40s"', async (reply, sentence) => {
  const fact = await ompSays(reply)
  expect(fact).toMatchObject({ kind: 'modelUnavailable' })
  expect(told(fact, 'omp')).toBe(sentence)
})

const LISTED = {
  configOptions: [
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select' as const,
      currentValue: 'one',
      options: [
        { value: 'one', name: 'One' },
        { value: 'two', name: 'Two' }
      ]
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      name: 'Thought Level',
      type: 'select' as const,
      currentValue: 'low',
      options: [{ value: 'low', name: 'Low' }]
    }
  ]
}
const GONE =
  'Antigravity can’t use this chat’s model, so Scout stopped. The bot’s owner can pick another model in Orca.'
const GENERAL = 'Antigravity ran into an error, so Scout stopped. Send again to retry.'

it.each([
  ['no longer lists the model', LISTED, { model: 'gone' }, GONE],
  ['lists no models at all', {}, { model: 'gone' }, GENERAL],
  ['runs the model but not at its effort', LISTED, { model: 'one', effort: 'high' }, GENERAL],
  ['lists the model but times out switching to it', LISTED, { model: 'two' }, GENERAL]
])('an agent that %s when a chat reopens', async (_what, catalog, picked, sentence) => {
  const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
  options.adoptSession(catalog)
  const error: unknown = await restoreReplacementModel(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members the restore reads.
    {
      launch: { spec: ANTIGRAVITY_LAUNCH_SPEC, intendedOptions: picked },
      connection: { exited: false, closed: false },
      options,
      deps: {},
      signal: new AbortController().signal
    } as unknown as Parameters<typeof restoreReplacementModel>[0],
    { record: () => '' },
    () => Promise.reject(new Error('timed out'))
  ).catch((caught: unknown) => caught)
  if (!(error instanceof AgentSessionStartFailure)) {
    throw new Error(`expected a start failure, got ${String(error)}`)
  }
  expect(error.fact).toMatchObject({ kind: 'modelUnavailable' })
  expect(told(error.fact, 'antigravity')).toBe(sentence)
})

it('gives the sentence when Claude says the model is not found', () => {
  const row = new ClaudeAssistantFailures().notice({
    type: 'assistant',
    error: 'model_not_found',
    message: { content: [{ type: 'text', text: 'There is an issue with the selected model.' }] }
  })
  expect(told(row?.failure, 'claude')).toBe(
    'Claude can’t use this chat’s model, so Scout stopped. The bot’s owner can pick another model in Orca.'
  )
})

it('gives the sentence when Codex says the model is not found', () => {
  const failures: unknown[] = []
  new CodexTurnFailures({
    activeTurn: () => 'turn-1',
    append: (_threadId, _payload, frame) => {
      failures.push(frame.body.failure)
      return CODEX_JOURNAL_ADMITTED
    }
  }).appendCompletion(
    {
      threadId: 'thread-1',
      turn: {
        id: 'turn-1',
        status: 'failed',
        error: { message: 'model not found', codexErrorInfo: 'modelNotFound' }
      }
    },
    'thread-1',
    () => {}
  )
  expect(told(failures[0], 'codex')).toBe(
    'Codex can’t use this chat’s model, so Scout stopped. The bot’s owner can pick another model in Orca.'
  )
})

it('keeps the general sentence for a failure an older version saved without proof', () => {
  const saved = { kind: 'modelUnavailable', detail: { text: 'provider/picked', audience: 'log' } }
  expect(told(saved, 'omp')).toBe('OMP ran into an error, so Scout stopped. Send again to retry.')
})
