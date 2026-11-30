import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

import { ANTIGRAVITY_ACP_DIALECT } from './antigravity-dialect'

const SIGNATURE_NOTICE = '\n\u26a0 INVALID_ARGUMENT (code 400): Corrupted thought signature.\n'
const AUTH_NOTICE = '\n\u26a0 UNAUTHENTICATED (code 401): Token expired.\n'

function complete(chunks: string[]) {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: ANTIGRAVITY_ACP_DIALECT,
    agentName: 'Antigravity'
  })
  try {
    lane.openPrompt('prompt-1', 1)
    const events = chunks.flatMap((text) =>
      lane.notification(
        'session/update',
        {
          sessionId: 'root',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
        },
        2
      )
    )
    const ending = lane
      .promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
      .find((event) => event.type === 'turn.end')
    return { events, ending, lost: lane.failures.takeSessionLoss() }
  } finally {
    lane.dispose()
  }
}

it('fails a normal completion after a status-code warning and retains its diagnostic and session', () => {
  const { events, ending, lost } = complete([SIGNATURE_NOTICE])
  expect(ending).toMatchObject({ state: 'completed', outcome: 'failure' })
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'item.update',
      body: expect.objectContaining({
        kind: 'status',
        tone: 'error',
        text: '\u26a0 INVALID_ARGUMENT (code 400): Corrupted thought signature.'
      })
    })
  )
  expect(lost).toBeUndefined()
})

it('keeps whole-chunk recognition consistent with the existing authentication warning', () => {
  for (const [notice, lead] of [
    [SIGNATURE_NOTICE, 'Corrupted'],
    [AUTH_NOTICE, 'Token']
  ]) {
    const split = notice.indexOf(lead)
    expect(complete([notice.slice(0, split), notice.slice(split)]).ending?.outcome).toBe('success')
    expect(complete(['\n', notice.trim(), '\n']).ending?.outcome).toBe('failure')
    expect(complete(['Earlier reply.', notice]).ending?.outcome).toBe('failure')
  }
})

it('preserves executor, transient-retry and quota warning classifications', () => {
  expect(
    complete(['\u26a0 agent executor error: generating and executing: rejected request.']).ending
      ?.outcome
  ).toBe('failure')
  const retry = complete(['\n\u26a0 Model produced invalid output.\n'])
  expect(retry.ending?.outcome).toBe('success')
  expect(retry.events).toContainEqual(
    expect.objectContaining({
      type: 'item.update',
      body: expect.objectContaining({ tone: 'warning' })
    })
  )
  const quota = complete(['\u26a0 RESOURCE_EXHAUSTED (code 429): You exceeded your current quota.'])
  expect(quota.ending?.outcome).toBe('failure')
  expect(quota.events).toContainEqual(
    expect.objectContaining({
      type: 'item.update',
      body: expect.objectContaining({ tone: 'warning' })
    })
  )
})

it('does not fail ordinary replies mentioning errors or quoting a warning', () => {
  for (const text of [
    'The request returned INVALID_ARGUMENT (code 400): Corrupted thought signature.',
    `The provider reported: ${SIGNATURE_NOTICE}`,
    `${SIGNATURE_NOTICE}I fixed the request.`,
    `\`\`\`\n${SIGNATURE_NOTICE}\`\`\``
  ]) {
    expect(complete([text]).ending?.outcome).toBe('success')
  }
})
