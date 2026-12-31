import { expect, it, vi } from 'vitest'
import { errorMessage } from '#shared/errors/error-message'
import { STT_WORKER_EXITED_ERROR } from '#shared/speech/dictation/host-dictation-error-messages'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import { rpcPayloadMember } from '../../transport/rpc/rpc-reader-payload'
import { MobileDictationTranscriptSoFar } from './mobile-dictation-audio-chunk'
import { startMobileDictation, type MobileDictationRun } from './mobile-dictation-engine-run'
import { MobileDictationHeldAudio } from './mobile-dictation-held-audio'
import { MobileDictationPendingAudioBudget } from './mobile-dictation-pending-audio-budget'
import { MobileDictationRecording } from './mobile-dictation-recording'
import { failActiveMobileDictation, retryMobileDictationOnHost } from './mobile-dictation-retry'
import type { DictationStatus } from './mobile-dictation-session-state'

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))

it('keeps a failed dictation available when Retry is refused for model setup', async () => {
  let modelReady = false
  let retryId = ''
  const client = createFakeRpcClient()
  client.sendRequest = async (method, params) => {
    if (method === 'speech.dictation.start') {
      const id = rpcPayloadMember(params, 'dictationId')
      if (typeof id !== 'string') {
        throw new Error('Expected a dictation ID')
      }
      retryId = id
      if (!modelReady) {
        return {
          id: '1',
          ok: false,
          error: { code: 'voice_model_not_selected', message: 'voice_model_not_selected' }
        }
      }
    }
    return rpcSuccess('1', {})
  }

  const recording = new MobileDictationRecording()
  const held = new MobileDictationHeldAudio()
  const transcript = new MobileDictationTranscriptSoFar()
  const failures: { message: string; kept: boolean }[] = []
  const replayed: number[][] = []
  const status: { current: DictationStatus } = { current: 'recording' }
  const inserted: string[] = []
  const run = mountFixture<MobileDictationRun>({
    activeId: { current: 'original' },
    audioPhase: { current: 'sending' },
    enabled: { current: true },
    engine: { current: { kind: 'host' } },
    generation: { current: 1 },
    client: { current: client },
    keptTranscript: transcript,
    recording: { current: recording },
    heldAudio: { current: held },
    pendingChunks: { current: new Set<Promise<void>>() },
    pendingAudioBudget: { current: new MobileDictationPendingAudioBudget() },
    sendHeldAudio: {
      current: () => {
        const chunk = held.takeNext()
        if (chunk) {
          replayed.push([...chunk.data])
        }
      }
    },
    finish: { current: async () => {} },
    worktreeId: { current: undefined },
    stopWhenStarted: { current: false },
    status,
    onTranscript: { current: (text: string) => inserted.push(text) },
    applyStatus: (next: DictationStatus) => {
      status.current = next
    },
    showEngine: () => {},
    closeDictationAudio: () => held.clear(),
    reportError: (err: unknown, kept = false) => failures.push({ message: errorMessage(err), kept })
  })
  recording.keep({ data: Uint8Array.of(1, 0, 2, 0), droppedBytes: 0 })
  transcript.note('original', 'Keep these words', 9)
  failActiveMobileDictation(run, 'original', new Error('Connection lost'))

  await retryMobileDictationOnHost(run, client)
  const keptWords = transcript.take(retryId)
  expect(recording.bytes).toBe(4)
  expect(failures).toEqual([
    { message: 'Connection lost', kept: true },
    { message: 'voice_model_not_selected', kept: true }
  ])
  expect(keptWords).toBe('Keep these words')
  expect(inserted).toEqual([])
  expect(replayed).toEqual([])

  modelReady = true
  await retryMobileDictationOnHost(run, client)
  expect(replayed).toEqual([[1, 0, 2, 0]])
})

it('keeps audio captured before a host start drop for Retry, while host refusals and empty starts still throw', async () => {
  const cases = [
    { name: 'disconnect with audio', audio: true, mode: 'disconnect', kept: true },
    { name: 'engine crash with audio', audio: true, mode: 'engine', kept: true },
    { name: 'disconnect before audio', audio: false, mode: 'disconnect', kept: false },
    { name: 'host refusal with audio', audio: true, mode: 'refusal', kept: false }
  ] as const
  for (const c of cases) {
    const client = createFakeRpcClient()
    client.sendRequest = async (method) => {
      if (method !== 'speech.dictation.start') {
        return rpcSuccess('1', {})
      }
      if (c.mode === 'disconnect') {
        throw new Error('Connection interrupted')
      }
      if (c.mode === 'engine') {
        return {
          id: '1',
          ok: false,
          error: { code: 'internal_error', message: STT_WORKER_EXITED_ERROR }
        }
      }
      return {
        id: '1',
        ok: false,
        error: { code: 'internal_error', message: 'dictation_model_busy' }
      }
    }
    const recording = new MobileDictationRecording()
    const held = new MobileDictationHeldAudio()
    const failures: { message: string; kept: boolean }[] = []
    const status: { current: DictationStatus } = { current: 'idle' }
    const run = mountFixture<MobileDictationRun>({
      activeId: { current: null },
      audioPhase: { current: 'closed' },
      enabled: { current: true },
      engine: { current: { kind: 'host' } },
      speech: { current: null },
      generation: { current: 0 },
      client: { current: client },
      keptTranscript: new MobileDictationTranscriptSoFar(),
      recording: { current: recording },
      heldAudio: { current: held },
      pendingChunks: { current: new Set<Promise<void>>() },
      pendingAudioBudget: { current: new MobileDictationPendingAudioBudget() },
      sendHeldAudio: { current: () => {} },
      finish: { current: async () => {} },
      worktreeId: { current: undefined },
      stopWhenStarted: { current: false },
      status,
      onTranscript: { current: () => {} },
      applyStatus: (next: DictationStatus) => {
        status.current = next
      },
      showEngine: () => {},
      closeDictationAudio: () => held.clear(),
      reportError: (err: unknown, kept = false) =>
        failures.push({ message: errorMessage(err), kept })
    })
    const capture = {
      open: async () => ({ ok: true as const }),
      begin: () => {
        if (c.audio) {
          recording.keep({ data: Uint8Array.of(1, 0, 2, 0), droppedBytes: 0 })
        }
        return true
      },
      end: async () => {},
      release: () => {},
      onChunk: () => ({ remove: () => {} }),
      onInterruption: () => ({ remove: () => {} })
    }
    if (c.kept) {
      await startMobileDictation(run, capture, false)
      expect(failures, c.name).toHaveLength(1)
      expect(failures[0].kept, c.name).toBe(true)
      expect(recording.bytes, c.name).toBe(4)
    } else {
      await expect(startMobileDictation(run, capture, false), c.name).rejects.toThrow()
      expect(failures, c.name).toEqual([])
    }
  }
})
