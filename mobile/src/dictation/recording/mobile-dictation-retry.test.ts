import { expect, it, vi } from 'vitest'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import { rpcPayloadMember } from '../../transport/rpc/rpc-reader-payload'
import { MobileDictationTranscriptSoFar } from './mobile-dictation-audio-chunk'
import type { MobileDictationRun } from './mobile-dictation-engine-run'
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
