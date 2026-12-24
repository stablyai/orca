import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { parsePairingCode } from '../../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { afterEach, expect, test, vi } from 'vitest'
import type { AgentVoiceStart } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-voice-adapter'
import * as voiceChat from './voice-chat'
import { liveVoiceMethod } from './live-voice'
import {
  request,
  SESSION,
  STRUCTURED_MOBILE_CLIENT
} from './protocol/structured-agent-session-rpc-client.test-fixture'
import { dispatcher } from './protocol/structured-agent-session-rpc.test-fixture'

afterEach(() => {
  vi.restoreAllMocks()
})

function setup() {
  const startVoice = vi.fn(({ emit }: AgentVoiceStart) => {
    emit({ type: 'answer', sdp: 'v=0 synthetic' })
    emit({ type: 'heard', role: 'user', text: 'review', final: true })
    return { stop: () => {} }
  })
  const host = {
    entry: { wake: async () => ({ ok: true }) },
    currentWork: async () => undefined,
    deps: { adapter: { startVoice } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a call reads only these fields of the chat.
  const chat = { host, sessionId: 'voice' } as unknown as voiceChat.VoiceChat
  vi.spyOn(voiceChat, 'openVoiceChat').mockResolvedValue(chat)
}

test('only the owning person, chat and current call can read captions or stop media', async () => {
  setup()
  const rpc = dispatcher({}, [liveVoiceMethod])
  const owner = { ...STRUCTURED_MOBILE_CLIENT, pairedDeviceId: 'phone-a' }
  const other = { ...owner, pairedDeviceId: 'phone-b' }
  const callId = 'bfff4a0b-fb07-4b2d-98c4-8aa81ad47026'
  const message = (action: string, fields: Record<string, unknown> = {}) =>
    request('agentSession.voiceConversation', { sessionId: SESSION, callId, action, ...fields })
  const start = message('start', {
    sdp: 'v=0\r\nm=audio 9 RTP/AVP 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
  })
  expect(
    await rpc.dispatch(start, {
      ...owner,
      caller: { kind: 'paired-device', deviceId: 'phone-a', agent: true }
    })
  ).toMatchObject({ ok: false })
  expect(
    await rpc.dispatch(start, {
      ...owner,
      callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-1' }
    })
  ).toMatchObject({ ok: false })
  expect(voiceChat.openVoiceChat).not.toHaveBeenCalled()
  expect(await rpc.dispatch(start, owner)).toMatchObject({
    ok: true,
    result: { sdp: 'v=0 synthetic' }
  })
  try {
    expect(await rpc.dispatch(message('poll'), other)).toMatchObject({ ok: false })
    expect(await rpc.dispatch(message('poll', { sessionId: 'session-beta' }), owner)).toMatchObject(
      { ok: false }
    )
    await rpc.dispatch(message('stop'), other)
    await rpc.dispatch(message('stop', { sessionId: 'session-beta' }), owner)
    await rpc.dispatch(message('stop', { callId: 'ed09513c-2de1-43f6-b76f-19062f06c697' }), owner)
    expect(await rpc.dispatch(message('poll'), owner)).toMatchObject({
      ok: true,
      result: { transcripts: [{ role: 'user', text: 'review' }] }
    })
  } finally {
    await rpc.dispatch(message('stop'), owner)
  }
  expect(await rpc.dispatch(message('poll'), owner)).toMatchObject({ ok: false })
})

test('stopping a call that is still opening settles its start and never wakes the chat', async () => {
  setup()
  const opening = Promise.withResolvers<voiceChat.VoiceChat>()
  vi.mocked(voiceChat.openVoiceChat).mockReturnValue(opening.promise)
  const rpc = dispatcher({}, [liveVoiceMethod])
  const owner = { ...STRUCTURED_MOBILE_CLIENT, pairedDeviceId: 'phone-a' }
  const ids = { sessionId: SESSION, callId: '7d4c1c2e-6f7e-4f0e-9d6c-0f2f3f8f7a11' }
  const started = rpc.dispatch(
    request('agentSession.voiceConversation', {
      ...ids,
      action: 'start',
      sdp: 'v=0\r\nm=audio 9 RTP/AVP 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
    }),
    owner
  )
  await vi.waitFor(() => expect(voiceChat.openVoiceChat).toHaveBeenCalled())
  await rpc.dispatch(request('agentSession.voiceConversation', { ...ids, action: 'stop' }), owner)
  expect(await started).toMatchObject({ ok: false })
  const wake = vi.fn(async () => ({ ok: true }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `wake` could be reached.
  opening.resolve({
    host: { entry: { wake } },
    sessionId: 'voice'
  } as unknown as voiceChat.VoiceChat)
  await new Promise((resolve) => setImmediate(resolve))
  expect(wake).not.toHaveBeenCalled()
})

test('a photo capability is single-use and scoped to the paired phone, chat and call', async () => {
  setup()
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-frame-test-'))
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [liveVoiceMethod]
  })
  const callId = 'df057023-2d70-41bf-98c1-067a050623dc'
  const pair = (name: string) => {
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'mobile',
      name,
      rotate: true
    })
    if (!offer.available) {
      throw new Error('Pairing unavailable')
    }
    const parsed = parsePairingCode(offer.pairingUrl)
    if (!parsed) {
      throw new Error('Missing mobile fixture')
    }
    const connection = pairedRuntimeConnectionFromOffer(parsed)
    return (action: string, fields: Record<string, unknown> = {}) =>
      sendRemoteRuntimeRequestOnSocket<{
        photo: { token: string; phase: string }
      }>(
        connection,
        'agentSession.voiceConversation',
        { sessionId: SESSION, action, callId, ...fields },
        5000,
        undefined,
        undefined,
        undefined,
        STRUCTURED_MOBILE_CLIENT.clientCapabilities
      )
  }
  try {
    await server.start()
    const owner = pair('one')
    const result = await owner('start', {
      sdp: 'v=0\r\nm=audio 9 RTP/AVP 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
    })
    if (!result.ok) {
      throw new Error(result.error.code)
    }
    try {
      // Unclaimed mobile offers are reused until the first phone authenticates.
      const other = pair('two')
      const poll = await owner('poll')
      if (!poll.ok) {
        throw new Error(poll.error.code)
      }
      const id = crypto.randomUUID()
      expect((await other('poll')).ok).toBe(false)
      expect((await other('cancelTask', { id })).ok).toBe(false)
      expect((await owner('poll', { callId: crypto.randomUUID() })).ok).toBe(false)
      const token = poll.result.photo.token
      const image = Buffer.concat([
        Buffer.from([
          255, 216, 255, 192, 0, 11, 8, 0, 8, 0, 8, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1, 0, 0, 63, 0
        ]),
        Buffer.alloc(380000, 2),
        Buffer.from([255, 217])
      ]).toString('base64')
      const share = { token, image, consent: true }
      expect((await other('shareFrame', share)).ok).toBe(false)
      expect((await owner('shareFrame', { ...share, sessionId: 'session-other' })).ok).toBe(false)
      expect((await owner('shareFrame', { ...share, consent: false })).ok).toBe(false)
      expect((await owner('shareFrame', { ...share, callId: crypto.randomUUID() })).ok).toBe(false)
      expect((await owner('shareFrame', share)).ok).toBe(true)
      expect((await other('cancelFrame', { token })).ok).toBe(false)
      expect((await other('poll')).ok).toBe(false)
      expect((await other('cancelTask', { id: token })).ok).toBe(false)
      expect(await owner('poll')).toMatchObject({
        ok: true,
        result: { photo: { id: token } }
      })
      expect((await owner('shareFrame', share)).ok).toBe(false)
    } finally {
      await owner('stop')
    }
  } finally {
    await server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
