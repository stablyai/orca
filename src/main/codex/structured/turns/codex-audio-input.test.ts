import { combinedQueueBody } from '../../../native-chat/agent-session-journal/queued-messages/journal-domain-queue-batch-body'
import { nativeChatAttachmentSpans } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { matchesAudioFormat } from '../../../native-chat/agent-session-attachments/agent-session-audio-format'
import {
  queuedMessageEditableText,
  queuedMessageWithEdit
} from '#shared/native-chat/input/queued-messages/queued-message-edit'
import { withRideAlong } from '../../../native-chat/agent-session-wire/structured-agent-session-automation-results'
import { withStoppedHistory } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { open, mkdtemp, rm, writeFile, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { SendBody } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { structuredAgentSessionSendBody } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { formatNativeChatFileReference } from '#shared/native-chat/input/composer/agent-image-paste'
import { codexMessageBlocks } from '../items/codex-structured-item-translation'
import { turnInputFor } from './codex-structured-message-options'

it('only promotes explicit MP3 uploads owned by this chat, including after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'audio-'))
  try {
    const options = { hasSession: () => true }
    const store = new AgentSessionAttachmentStore(root, options)
    const bytes = Buffer.alloc(834)
    for (const offset of [0, 417]) {
      bytes.set([0xff, 0xfb, 0x90, 0], offset)
    }
    const callerKey = 'client'
    const upload = await store.startUpload({
      callerKey,
      sessionId: 'one',
      name: '短 音频.MP3',
      byteLength: bytes.length
    })
    await store.appendBytes({ ...upload, callerKey }, 0, bytes)
    const { path } = await store.commitUpload({ ...upload, callerKey })
    const token = formatNativeChatFileReference(path)
    const body = SendBody.parse(
      structuredAgentSessionSendBody(
        `listen ${token}`,
        [{ path: 'pic.jpg', previewUri: '' }],
        [],
        nativeChatAttachmentSpans(`listen ${token}`)
      )
    )
    expect(body.blocks).toEqual([
      { type: 'text', text: 'listen ' },
      { type: 'text', text: token, audioPath: path },
      { type: 'image-ref', path: 'pic.jpg' }
    ])
    const restored = new AgentSessionAttachmentStore(root, options)
    expect(await restored.audioUploadBytes('two', path)).toBe(0)
    expect(await restored.audioUploadBytes('one', path)).toBe(bytes.length)
    const authorized = new Map([[path, bytes.length]])
    const content = turnInputFor({}, body, undefined, authorized)
    expect(content).toEqual([
      { type: 'text', text: 'listen ' },
      { type: 'localAudio', path },
      { type: 'localImage', path: 'pic.jpg' }
    ])
    expect(codexMessageBlocks({ type: 'userMessage', id: 'm', content })).toEqual(body.blocks)
    expect(
      turnInputFor({}, structuredAgentSessionSendBody(token, []), undefined, authorized)
    ).toEqual([{ type: 'text', text: token }])
    expect(turnInputFor({}, body)[1]).toEqual({ type: 'text', text: token })
    expect(
      SendBody.safeParse({ ...body, blocks: [{ type: 'text', text: 'hidden', audioPath: path }] })
        .success
    ).toBe(false)
    await truncate(path, 52428801)
    expect(await restored.audioUploadBytes('one', path)).toBe(0)
    await writeFile(path, 'not MP3 data')
    expect(await restored.audioUploadBytes('one', path)).toBe(0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps independent selections of one upload in a batch without promoting typed copies', () => {
  const path = '/clips/a.wav'
  const text = 'play @/clips/a.wav then mention @/clips/a.wav'
  const body = structuredAgentSessionSendBody(
    text,
    [],
    [],
    nativeChatAttachmentSpans(text).slice(0, 1)
  )
  const batch = combinedQueueBody([{ body }, { body }])
  let refusal: unknown
  try {
    turnInputFor({}, batch, undefined, new Map([[path, 26 * 1024 * 1024]]))
  } catch (error) {
    refusal = error
  }
  expect(refusal).toMatchObject({
    outcome: {
      state: 'rejected',
      rejection: { kind: 'attachmentInvalid', attachment: { reason: 'totalTooLarge' } }
    }
  })
  expect(turnInputFor({}, batch, undefined, new Map([[path, 100]]))).toEqual([
    { type: 'text', text: 'Queued 1\n\nplay ' },
    { type: 'localAudio', path },
    { type: 'text', text: ' then mention @/clips/a.wav\n\n---\n\nQueued 2\n\nplay ' },
    { type: 'localAudio', path },
    { type: 'text', text: ' then mention @/clips/a.wav' }
  ])
})

it('preserves the selected file and surrounding text through edits and context injection', () => {
  const path = '/clips/a.wav'
  let text = 'listen @/clips/a.wav now'
  let body: Parameters<typeof withRideAlong>[0] = structuredAgentSessionSendBody(
    text,
    [],
    [],
    nativeChatAttachmentSpans(text)
  )
  for (let i = 0; i < 2; i++) {
    text += '!'
    expect(`${queuedMessageEditableText(body)}!`).toBe(text)
    const edit = queuedMessageWithEdit(body, { text })
    if (!edit.ok) {
      throw new Error(edit.reason)
    }
    body = edit.body
  }
  for (const carried of [
    withRideAlong(body, ['note']),
    withStoppedHistory(body, [{ words: 'old', clientMessageId: 'one' }])
  ]) {
    expect(turnInputFor({}, carried, undefined, new Map([[path, 100]])).slice(1)).toEqual([
      { type: 'text', text: 'listen ' },
      { type: 'localAudio', path },
      { type: 'text', text: ' now!!' }
    ])
  }
  expect(queuedMessageWithEdit(body, { text: '`@/clips/a.wav`' })).toMatchObject({
    ok: true,
    body: { blocks: [{ type: 'text', text: '`@/clips/a.wav`' }] }
  })
  const ambiguous = '@/clips/a.wav listen @/clips/a.wav now'
  expect(queuedMessageWithEdit(body, { text: ambiguous })).toMatchObject({
    ok: true,
    body: { blocks: [{ type: 'text', text: ambiguous }] }
  })
  expect(queuedMessageWithEdit(body, { text: 'removed' })).toMatchObject({
    ok: true,
    body: { blocks: [{ type: 'text', text: 'removed' }] }
  })
})

it('rejects multiplexed or relabeled containers while recognizing streaming audio', async () => {
  const root = await mkdtemp(join(tmpdir(), 'audio-'))
  try {
    const check = async (bytes: Buffer, name: string) => {
      const path = join(root, name)
      await writeFile(path, bytes)
      const file = await open(path, 'r')
      try {
        return await matchesAudioFormat(file, bytes.length, name)
      } finally {
        await file.close()
      }
    }
    // EBML header, unknown-size Segment, Tracks, then an unknown-size Cluster.
    const webm = (mixed: boolean) =>
      Buffer.concat([
        Buffer.from('1a45dfa3874282847765626d1853806701ffffffffffffff1654ae6b', 'hex'),
        Buffer.from([mixed ? 0x92 : 0x8d]),
        Buffer.from('ae8b8381028686415f4f505553', 'hex'),
        mixed ? Buffer.from('ae83838101', 'hex') : Buffer.alloc(0),
        Buffer.from('1f43b675ffe78100a38581000080f8', 'hex')
      ])
    // One 16-bit PCM sample at 8 kHz.
    const wave = Buffer.from(
      '524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000',
      'hex'
    )
    expect(await check(wave, 'one.WAV')).toBe(true)
    expect(await check(wave.subarray(0, -1), 'short.wav')).toBe(false)
    for (const tag of [0x1234, 3, 0xfffe]) {
      const invalid = Buffer.from(wave)
      invalid.writeUInt16LE(tag, 20)
      expect(await check(invalid, 'bad.wav')).toBe(false)
    }
    expect(await check(webm(false), 'a.webm')).toBe(true)
    expect(await check(webm(true), 'mixed.webm')).toBe(false)
    const extended = Buffer.from(
      '524946463e00000057415645666d742028000000feff0100401f0000803e00000200100016001000040000000100000000001000800000aa00389b7164617461020000000000',
      'hex'
    )
    expect(await check(extended, 'extended.wav')).toBe(true)
    expect(await check(webm(false), 'renamed.m4a')).toBe(false)
    const page = (serial: number, index: number, flags: number, data: string) => {
      const header = Buffer.alloc(28)
      header.write('OggS')
      header[5] = flags
      header[14] = serial
      header[18] = index
      header[26] = 1
      header[27] = data.length
      return Buffer.concat([header, Buffer.from(data)])
    }
    const first = page(1, 0, 2, 'OpusHead\x01\x01'.padEnd(19, '\0'))
    const last = page(1, 1, 4, 'audio')
    expect(await check(Buffer.concat([first, last]), 'a.ogg')).toBe(true)
    expect(await check(Buffer.concat([first, page(2, 0, 2, 'theora'), last]), 'mixed.ogg')).toBe(
      false
    )
    expect(await check(first, 'truncated.ogg')).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
