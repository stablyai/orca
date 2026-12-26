import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { cloudTranscriptionTimeoutMs } from '#shared/speech/dictation/dictation-finish-deadlines'
import { CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR } from '#shared/speech/dictation/host-dictation-error-messages'
import * as teamCapabilities from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { CloudTranscriptionTarget } from './cloud-transcription-target'
import { OpenAiTranscriptionSession } from './openai-transcription-client'
import { createCompatibleTranscriptionSession } from './stt-local-segment-session'

const RATE = 16000
const speech = new Float32Array(6400).fill(0.1)
const pause = new Float32Array(9600)

async function withReceiver(
  receive: (samples: Buffer, response: ServerResponse, url: string | undefined) => void,
  run: (target: CloudTranscriptionTarget) => Promise<void>
): Promise<void> {
  const server = createServer((request, response) => {
    void (async () => {
      const body: Buffer[] = []
      for await (const chunk of request) {
        body.push(chunk)
      }
      const form = await new Response(Buffer.concat(body), {
        headers: { 'content-type': request.headers['content-type'] ?? '' }
      }).formData()
      const wav = form.get('file')
      if (!(wav instanceof Blob)) {
        throw new Error('Expected WAV upload')
      }
      receive(Buffer.from(await wav.arrayBuffer()).subarray(44), response, request.url)
    })().catch(() => response.writeHead(500).end())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address')
    }
    await run({
      url: `http://127.0.0.1:${address.port}/v1/audio/transcriptions`,
      model: 'fixture',
      label: 'fixture',
      apiKey: '',
      streamLocalSegments: true
    })
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

function transcribed(response: ServerResponse, text: string): void {
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text }))
}

it('keeps quiet phrases between pauses and preserves the final tail', async () => {
  const captures: Buffer[] = []
  const { promise: heard, resolve: onPartial } = Promise.withResolvers<string>()
  await withReceiver(
    (samples, response) => {
      captures.push(samples)
      transcribed(response, ['Start.', 'Quiet phrase.', 'Tail.'][captures.length - 1])
    },
    async (target) => {
      const session = await createCompatibleTranscriptionSession(
        async () => target,
        undefined,
        onPartial
      )
      session.feedAudio(speech, RATE)
      session.feedAudio(pause, RATE)
      expect(await heard).toBe('Start.')
      session.feedAudio(new Float32Array(19200).fill(0.004), RATE)
      session.feedAudio(pause, RATE)
      session.feedAudio(speech.subarray(0, 153), RATE)
      expect(await session.finish()).toBe('Start. Quiet phrase. Tail.')
      expect(captures.map((pcm) => pcm.length / 2)).toEqual([16000, 28800, 153])
      expect(captures[1].readInt16LE(0)).toBe(131)
      expect(captures[1].readInt16LE(2 * 19199)).toBe(131)
    }
  )
})

it('blocks segment and fallback uploads when the team disables voice mid-recording', async () => {
  let uploads = 0
  const { promise: heard, resolve: onPartial } = Promise.withResolvers<string>()
  await withReceiver(
    (_samples, response) => {
      uploads += 1
      transcribed(response, 'First.')
    },
    async (target) => {
      const session = await createCompatibleTranscriptionSession(
        async () => target,
        undefined,
        onPartial
      )
      session.feedAudio(speech, RATE)
      session.feedAudio(pause, RATE)
      expect(await heard).toBe('First.')
      const policy = vi.spyOn(teamCapabilities, 'isTeamFeatureBlocked').mockReturnValue(true)
      try {
        session.feedAudio(speech, RATE)
        session.feedAudio(pause, RATE)
        await expect(session.finish()).rejects.toThrow(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
        expect(uploads).toBe(1)
      } finally {
        policy.mockRestore()
      }
    }
  )
})

it('blocks segment and fallback uploads when the provider is removed or changed mid-recording', async () => {
  const cases: {
    next: (target: CloudTranscriptionTarget) => CloudTranscriptionTarget
    error: string
  }[] = [
    {
      next: () => {
        throw new Error('The OpenAI-compatible speech provider is not set up')
      },
      error: 'The OpenAI-compatible speech provider is not set up'
    },
    {
      next: (target) => ({ ...target, streamLocalSegments: false }),
      error: 'The OpenAI-compatible speech provider changed during recording'
    },
    {
      next: (target) => ({ ...target, apiKey: 'rotated-key' }),
      error: 'The OpenAI-compatible speech provider changed during recording'
    }
  ]
  for (const { next, error } of cases) {
    let uploads = 0
    const previews: string[] = []
    const { promise: heard, resolve: onFirst } = Promise.withResolvers<void>()
    await withReceiver(
      (_samples, response) => {
        uploads += 1
        transcribed(response, 'First.')
      },
      async (target) => {
        let current: () => CloudTranscriptionTarget = () => target
        const session = await createCompatibleTranscriptionSession(
          async () => current(),
          undefined,
          (text) => {
            previews.push(text)
            if (text === 'First.') {
              onFirst()
            }
          }
        )
        session.feedAudio(speech, RATE)
        session.feedAudio(pause, RATE)
        await heard
        current = () => next(target)
        session.feedAudio(speech, RATE)
        session.feedAudio(pause, RATE)
        await expect(session.finish()).rejects.toThrow(error)
        expect(uploads).toBe(1)
        expect(previews).toEqual(['First.', ''])
      }
    )
  }
})

it('uploads a forced split and tail without losing or resending samples', async () => {
  const audio = new Float32Array(13 * RATE + 3).fill(0.125)
  audio.fill(0.25, 9 * RATE)
  const expected = Buffer.alloc(audio.length * 2)
  audio.forEach((value, index) => expected.writeInt16LE(Math.round(value * 32767), index * 2))
  const captures: Buffer[] = []
  const { promise: heard, resolve: onPartial } = Promise.withResolvers<string>()
  await withReceiver(
    (samples, response) => {
      captures.push(samples)
      transcribed(response, captures.length === 1 ? 'First.' : 'Tail.')
    },
    async (target) => {
      const session = await createCompatibleTranscriptionSession(
        async () => target,
        undefined,
        onPartial
      )
      session.feedAudio(audio, RATE)
      expect(await heard).toBe('First.')
      expect(await session.finish()).toBe('First. Tail.')
      expect(captures).toHaveLength(2)
      const received = Buffer.concat(captures)
      expect(received.length).toBe(expected.length)
      expect(received.equals(expected)).toBe(true)
    }
  )
})

it('clears a stale preview and uses the complete recording after a middle segment fails', async () => {
  const captures: Buffer[] = []
  const previews: string[] = []
  const { promise: cleared, resolve: onClear } = Promise.withResolvers<void>()
  await withReceiver(
    (samples, response) => {
      captures.push(samples)
      if (captures.length === 2) {
        response.writeHead(500).end()
        return
      }
      transcribed(response, captures.length === 1 ? 'Preview.' : 'Entire recording.')
    },
    async (target) => {
      const session = await createCompatibleTranscriptionSession(
        async () => target,
        undefined,
        (text) => {
          previews.push(text)
          if (!text) {
            onClear()
          }
        }
      )
      session.feedAudio(speech, RATE)
      session.feedAudio(pause, RATE)
      session.feedAudio(new Float32Array(4800).fill(0.005), RATE)
      session.feedAudio(pause, RATE)
      await cleared
      session.feedAudio(new Float32Array(3200).fill(0.25), RATE)
      expect(await session.finish()).toBe('Entire recording.')
      expect(previews).toEqual(['Preview.', ''])
      expect(captures.map((pcm) => pcm.length / 2)).toEqual([16000, 14400, 33600])
      const firstTwoSegments = Buffer.concat(captures.slice(0, 2))
      const recordedBeforeFailure = captures[2].subarray(0, 2 * 30400)
      expect(recordedBeforeFailure.length).toBe(firstTwoSegments.length)
      expect(recordedBeforeFailure.equals(firstTwoSegments)).toBe(true)
      expect(captures[2].readInt16LE(2 * 33599)).toBe(8192)
    }
  )
})

it.each([false, true])(
  'aborts an outstanding decode when fallback is %s',
  async (fallback) => {
    let uploads = 0
    const { promise: decodeStarted, resolve: onDecode } = Promise.withResolvers<void>()
    const { promise: requestClosed, resolve: onClose } = Promise.withResolvers<void>()
    await withReceiver(
      (_samples, response) => {
        uploads += 1
        if (fallback && uploads === 1) {
          response.writeHead(500).end()
          return
        }
        response.once('close', onClose)
        onDecode()
      },
      async (target) => {
        const previews: string[] = []
        const session = await createCompatibleTranscriptionSession(
          async () => target,
          undefined,
          (text) => {
            previews.push(text)
          }
        )
        session.feedAudio(speech, RATE)
        const final = session.finish()
        await decodeStarted
        session.cancel()
        expect(await final).toBe('')
        await requestClosed
        expect(previews).toEqual([])
        expect(uploads).toBe(fallback ? 2 : 1)
      }
    )
  },
  5000
)

it('refuses HTTP redirects in both segment and fallback requests and leaves remote providers in batch', async () => {
  const urls: (string | undefined)[] = []
  await withReceiver(
    (_samples, response, url) => {
      urls.push(url)
      response.writeHead(307, { location: '/must-not-follow' }).end()
    },
    async (target) => {
      const session = await createCompatibleTranscriptionSession(
        async () => target,
        undefined,
        () => {}
      )
      session.feedAudio(speech, RATE)
      await expect(session.finish()).rejects.toThrow()
      expect(urls).toEqual(['/v1/audio/transcriptions', '/v1/audio/transcriptions'])

      const batch = await createCompatibleTranscriptionSession(
        async () => ({ ...target, url: 'https://example.com/v1/audio/transcriptions' }),
        undefined,
        () => {}
      )
      expect(batch).toBeInstanceOf(OpenAiTranscriptionSession)

      const fallbackBatch = await createCompatibleTranscriptionSession(
        async () => {
          throw new Error('The OpenAI-compatible speech provider is not set up')
        },
        undefined,
        () => {}
      )
      expect(fallbackBatch).toBeInstanceOf(OpenAiTranscriptionSession)

      await expect(
        createCompatibleTranscriptionSession(
          async () => {
            throw new Error(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
          },
          undefined,
          () => {}
        )
      ).rejects.toThrow(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
    }
  )
})

it.each(['deadline', 'cancel queue', 'cancel fallback'])(
  'shares one Stop allowance with a slow segment queue (%s)',
  async (ending) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const requests: { signal: AbortSignal; wavBytes: number }[] = []
    const segment = Promise.withResolvers<Response>()
    const fallback = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const file = init.body instanceof FormData ? init.body.get('file') : null
      if (!(file instanceof Blob) || !init.signal) {
        throw new Error('Expected WAV and abort signal')
      }
      requests.push({ signal: init.signal, wavBytes: file.size })
      if (requests.length === 1) {
        started.resolve()
        return segment.promise
      }
      return fallback.promise
    })
    try {
      const previews: string[] = []
      const session = await createCompatibleTranscriptionSession(
        async () => ({
          url: 'http://127.0.0.1:8123/v1/audio/transcriptions',
          model: 'fixture',
          label: 'fixture',
          apiKey: '',
          streamLocalSegments: true
        }),
        undefined,
        (text) => previews.push(text)
      )
      session.feedAudio(speech, RATE)
      session.feedAudio(pause, RATE)
      session.feedAudio(speech, RATE)
      await started.promise

      const totalSamples = 2 * speech.length + pause.length
      const budget = cloudTranscriptionTimeoutMs(totalSamples)
      const finals: string[] = []
      const outcome = session.finish().then(
        (text) => {
          if (text) {
            finals.push(text)
          }
          return { text }
        },
        (error: unknown) => ({ error })
      )
      await vi.advanceTimersByTimeAsync(4999)
      expect(requests).toHaveLength(1)
      if (ending === 'cancel queue') {
        session.cancel()
        expect(await outcome).toEqual({ text: '' })
      } else {
        await vi.advanceTimersByTimeAsync(1)
        expect(requests).toHaveLength(2)
        expect(requests[0].signal.aborted).toBe(true)
        expect(requests[1].wavBytes).toBe(44 + 2 * totalSamples)
        if (ending === 'cancel fallback') {
          session.cancel()
          expect(await outcome).toEqual({ text: '' })
        } else {
          await vi.advanceTimersByTimeAsync(budget - 5001)
          expect(requests[1].signal.aborted).toBe(false)
          await vi.advanceTimersByTimeAsync(1)
          expect(await outcome).toEqual({ error: new Error('fixture transcription timed out.') })
        }
      }
      expect(requests.every(({ signal }) => signal.aborted)).toBe(true)

      // An uncooperative transport may still resolve after abort. That text has no recipient.
      segment.resolve(Response.json({ text: 'Late segment' }))
      fallback.resolve(Response.json({ text: 'Late fallback' }))
      await vi.advanceTimersByTimeAsync(0)
      expect(requests).toHaveLength(ending === 'cancel queue' ? 1 : 2)
      expect(previews).toEqual([])
      expect(finals).toEqual([])
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  }
)
