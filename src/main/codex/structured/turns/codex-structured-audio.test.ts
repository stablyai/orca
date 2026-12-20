import { expect, it } from 'vitest'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { structuredAgentSessionSendBody } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  SendBody,
  MAX_PROMPT_BYTES
} from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { isAdmissibleAgentJournalMessageBody } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import { codexMessageBlocks } from '../items/codex-structured-item-translation'
import { decodeCodexTranscriptLine } from '../../../native-chat/transcript-decoding/transcript-line-decoders-codex'
import { turnInputFor } from './codex-structured-message-options'

import { admittedMessageBody } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-message-admitted'
const wav = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQIAAAAAAA=='

it('mirrors an audio placeholder while preserving the provider input', () => {
  const body = structuredAgentSessionSendBody('', [], [], wav)
  expect(admittedMessageBody(body).blocks).toEqual([
    { type: 'text', text: '[Audio]', presentation: 'audio' }
  ])
  expect(turnInputFor({}, body)).toEqual([{ type: 'audio', url: wav }])
})

it('preserves WAV input through send and journal validation and hides audio on replay', () => {
  const body = SendBody.parse(structuredAgentSessionSendBody('listen', [], [], wav))
  expect(isAdmissibleAgentJournalMessageBody(body)).toBe(true)
  const content = turnInputFor({}, body)
  expect(content).toEqual([
    { type: 'text', text: 'listen' },
    { type: 'audio', url: wav }
  ])
  expect(codexMessageBlocks({ id: 'a', type: 'userMessage', content })).toEqual([
    { type: 'text', text: 'listen' },
    { type: 'text', text: '[Audio]', presentation: 'audio' }
  ])
  const payload = { type: 'message', role: 'user', content: [{ type: 'input_audio', data: wav }] }
  const line = JSON.stringify({ type: 'response_item', payload })
  expect(decodeCodexTranscriptLine(line, 'a')?.blocks).toEqual([
    { type: 'text', text: '[Audio]', presentation: 'audio' }
  ])
})

it('rejects external URLs, malformed or mislabeled recordings and oversized mixed sends', () => {
  expect(SendBody.safeParse(structuredAgentSessionSendBody('', [], [], wav)).success).toBe(true)
  for (const url of [
    'https://example.org/a.wav',
    wav.replace('wav', 'mpeg'),
    wav.slice(0, -4),
    wav.replace('UklG', 'AAAA'),
    `${wav}!`
  ]) {
    const body = structuredAgentSessionSendBody('', [], [], url)
    expect(SendBody.safeParse(body).success).toBe(false)
    expect(() => turnInputFor({}, body)).toThrow()
  }
  const oversized = structuredAgentSessionSendBody('a'.repeat(MAX_PROMPT_BYTES), [], [], wav)
  expect(SendBody.safeParse(oversized).success).toBe(false)
})

function minuteWav() {
  const bytes = Buffer.alloc(44 + 60 * 16000 * 2)
  Buffer.from(wav.split(',')[1]!, 'base64').copy(bytes)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  return `data:audio/wav;base64,${bytes.toString('base64')}`
}

it('admits a minute of local audio but enforces a cumulative audio limit', () => {
  const url = minuteWav()
  const body = SendBody.parse(structuredAgentSessionSendBody('listen', [], [], url))
  expect(turnInputFor({}, body)[1]?.url === url).toBe(true)
  expect(SendBody.safeParse({ ...body, blocks: [...body.blocks, ...body.blocks] }).success).toBe(
    false
  )
})

it('retains the original recording for delivery and excludes its bytes from history and queue publication', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    const body = structuredAgentSessionSendBody('', [], [], minuteWav())
    const send = async (queued: boolean, recording = body) => {
      const id = hostTestOperationId()
      const fields = {
        body: recording,
        ...(queued ? { delivery: 'queue-if-active' as const } : {})
      }
      const envelope = rig.envelope(fields, 'agentSession.send', id)
      const result = await rig.host.send(QUEUED_RIG_CALLER, { ...fields, envelope, userSend: true })
      expect(result).toMatchObject({ ok: true })
      return id
    }
    const id = await send(false)
    const source = await rig.journal().reads.submissionBody(id)
    expect(source?.blocks[0]?.type).toBe('audio')
    await send(true, structuredAgentSessionSendBody('', [], [], wav))
    const fields = { body, delivery: 'queue-if-active' as const }
    const envelope = rig.envelope(fields, 'agentSession.send', hostTestOperationId())
    const overflow = await rig.host.send(QUEUED_RIG_CALLER, { ...fields, envelope, userSend: true })
    expect(overflow).toMatchObject({ ok: false, refusal: { details: { reason: 'queueTooLarge' } } })
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history.ok && history.page.queuedMessages?.[0]?.body.blocks[0]).toMatchObject({
      text: '[Audio]'
    })
    expect(JSON.stringify(history).includes('data:audio')).toBe(false)
  } finally {
    await rig.dispose()
  }
})
