import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { DoubaoSpeechCredentials } from '../../shared/speech/speech-types'
import {
  buildDoubaoSaucRequest,
  decodeDoubaoSaucFrame,
  doubaoSaucHeaders,
  encodeDoubaoAudioRequest,
  encodeDoubaoFullClientRequest
} from './doubao-sauc-protocol'
import { DoubaoSaucTranscript } from './doubao-sauc-transcript'
import type { SttEvent } from './stt-service'

const credentials: DoubaoSpeechCredentials = {
  authMode: 'api-key',
  apiKey: 'api-secret',
  appKey: '',
  accessKey: '',
  resourceId: 'volc.seedasr.sauc.duration'
}

describe('Doubao SAUC protocol', () => {
  it('encodes a gzipped JSON client request and maps vocabulary only when present', async () => {
    const request = buildDoubaoSaucRequest({
      connectId: 'connect-id',
      language: 'zh',
      vocabulary: ['Orca', 'Orca', 'Voice']
    })
    const frame = await encodeDoubaoFullClientRequest(request)

    expect([...frame.subarray(0, 4)]).toEqual([0x11, 0x10, 0x11, 0])
    expect(frame.readUInt32BE(4)).toBe(frame.byteLength - 8)
    expect(JSON.parse(gunzipSync(frame.subarray(8)).toString('utf8'))).toEqual({
      user: { uid: 'connect-id' },
      audio: {
        format: 'pcm',
        codec: 'raw',
        rate: 16000,
        bits: 16,
        channel: 1,
        language: 'zh-CN'
      },
      request: {
        model_name: 'bigmodel',
        enable_itn: true,
        enable_punc: true,
        enable_ddc: true,
        enable_nonstream: true,
        show_utterances: true,
        result_type: 'full',
        corpus: { context: JSON.stringify({ hotwords: [{ word: 'Orca' }, { word: 'Voice' }] }) }
      }
    })

    const empty = buildDoubaoSaucRequest({ connectId: 'connect-id', language: 'auto' })
    expect(empty.audio).toEqual({ format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 })
    expect(empty.request).not.toHaveProperty('corpus')
  })

  it('preserves the Bengali language hint advertised by the model', () => {
    expect(buildDoubaoSaucRequest({ connectId: 'connect-id', language: 'bn' }).audio).toMatchObject(
      { language: 'bn-BD' }
    )
  })

  it('encodes the final audio packet with a negative sequence', async () => {
    const frame = await encodeDoubaoAudioRequest(Buffer.from([1, 2, 3]), 7, true)

    expect([...frame.subarray(0, 4)]).toEqual([0x11, 0x23, 0x01, 0])
    expect(frame.readInt32BE(4)).toBe(-7)
    expect(gunzipSync(frame.subarray(12))).toEqual(Buffer.from([1, 2, 3]))
  })

  it('decodes gzip and uncompressed full server responses', async () => {
    const response = { result: { utterances: [{ text: 'hello', definite: true }] } }
    const json = Buffer.from(JSON.stringify(response))
    const gzip = gzipSync(json)
    const full = Buffer.alloc(8 + gzip.byteLength)
    full.set([0x11, 0x90, 0x11, 0], 0)
    full.writeUInt32BE(gzip.byteLength, 4)
    gzip.copy(full, 8)
    expect((await decodeDoubaoSaucFrame(full)).payload).toEqual(
      JSON.parse(gunzipSync(gzip).toString('utf8'))
    )

    const plain = Buffer.alloc(8 + json.byteLength)
    plain.set([0x11, 0x90, 0x10, 0], 0)
    plain.writeUInt32BE(json.byteLength, 4)
    json.copy(plain, 8)
    expect((await decodeDoubaoSaucFrame(plain)).payload).toEqual(response)
  })

  it('rejects gzip responses that expand beyond the response limit', async () => {
    const gzip = gzipSync(Buffer.from(JSON.stringify({ text: 'x'.repeat(1024 * 1024) })))
    const frame = Buffer.alloc(8 + gzip.byteLength)
    frame.set([0x11, 0x90, 0x11, 0], 0)
    frame.writeUInt32BE(gzip.byteLength, 4)
    gzip.copy(frame, 8)

    await expect(decodeDoubaoSaucFrame(frame)).rejects.toThrow()
  })

  it('reads the final-package flag alongside a server sequence', async () => {
    const payload = Buffer.from('{}')
    const frame = Buffer.alloc(12 + payload.byteLength)
    frame.set([0x11, 0x93, 0x10, 0], 0)
    frame.writeInt32BE(42, 4)
    frame.writeUInt32BE(payload.byteLength, 8)
    payload.copy(frame, 12)

    expect(await decodeDoubaoSaucFrame(frame)).toEqual({
      messageType: 0x9,
      sequence: 42,
      event: undefined,
      isLastPackage: true,
      payload: {}
    })
  })

  it('parses the error code and message from an error frame', async () => {
    const message = Buffer.from('resource rejected')
    const frame = Buffer.alloc(12 + message.byteLength)
    frame.set([0x11, 0xf0, 0, 0], 0)
    frame.writeUInt32BE(401, 4)
    frame.writeUInt32BE(message.byteLength, 8)
    message.copy(frame, 12)

    expect(await decodeDoubaoSaucFrame(frame)).toEqual({
      messageType: 0xf,
      errorCode: 401,
      event: undefined,
      isLastPackage: false,
      payload: 'resource rejected'
    })
  })

  it('emits active utterances as partials and commits each definite utterance once', () => {
    const events: SttEvent[] = []
    const transcript = new DoubaoSaucTranscript((event) => events.push(event))
    transcript.consume({
      result: {
        utterances: [{ text: 'hello', definite: false, start_time: 0, end_time: 200 }]
      }
    })
    transcript.consume({
      result: {
        utterances: [{ text: 'corrected hello', definite: true, start_time: 0, end_time: 200 }]
      }
    })
    transcript.consume({
      result: {
        utterances: [{ text: 'hello', definite: true, start_time: 0, end_time: 200 }]
      }
    })

    expect(events).toEqual([
      { type: 'partial', text: 'hello' },
      { type: 'final', text: 'corrected hello' },
      { type: 'partial', text: '' }
    ])
  })

  it('sends both credential modes only in their required upgrade headers', () => {
    expect(doubaoSaucHeaders(credentials, 'connect-id', 'request-id')).toEqual({
      'X-Api-Resource-Id': 'volc.seedasr.sauc.duration',
      'X-Api-Connect-Id': 'connect-id',
      'X-Api-Request-Id': 'request-id',
      'X-Api-Key': 'api-secret'
    })
    expect(
      doubaoSaucHeaders(
        {
          ...credentials,
          authMode: 'app-token',
          apiKey: '',
          appKey: 'app-id',
          accessKey: 'access-secret'
        },
        'another-id',
        'request-id-2'
      )
    ).toEqual({
      'X-Api-Resource-Id': 'volc.seedasr.sauc.duration',
      'X-Api-Connect-Id': 'another-id',
      'X-Api-Request-Id': 'request-id-2',
      'X-Api-App-Key': 'app-id',
      'X-Api-Access-Key': 'access-secret'
    })
  })
})
