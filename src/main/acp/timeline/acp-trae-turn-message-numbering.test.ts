import { expect, it } from 'vitest'
import { TRAE_ACP_DIALECT } from '../acp-dialects/trae-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

function textRows(translator: AcpTimelineTranslator, replay: unknown[]): unknown[] {
  return replay.flatMap((params, at) =>
    translator
      .notification('session/update', params, at + 10)
      .flatMap((event) => (event.type === 'text.delta' ? [event.item] : []))
  )
}

it('keeps Trae message rows apart when a restarted process reuses msg_0', () => {
  const chunk = {
    sessionId: 'trae-session',
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'msg_0',
      content: { type: 'text', text: 'hello' }
    }
  }
  const processRows = () => {
    const translator = new AcpTimelineTranslator({
      sessionId: 'trae-session',
      dialect: TRAE_ACP_DIALECT
    })
    translator.openPrompt('send-1', 1)
    return textRows(translator, [chunk, chunk])
  }
  const [a1, a2] = processRows()
  const [b1] = processRows()
  expect(a1).toBeDefined()
  expect(a1).toEqual(a2)
  expect(a1).not.toEqual(b1)
})
