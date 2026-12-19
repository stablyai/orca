import { afterEach, expect, it, vi } from 'vitest'
import { buildOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import type { SessionFileCandidate } from '../../session-scanner-types'
import {
  registerTranscriptConsumer,
  resetTranscriptConsumersForTests,
  type TranscriptReadOutcome,
  type TranscriptReadStart
} from '../../transcripts/session-transcript-consumers'
import { readOrcaJournalTranscript } from './session-scanner-orca-journal-reader'

const worker = vi.hoisted(() => ({ capture: vi.fn(), parse: vi.fn() }))
vi.mock('./session-scanner-orca-journal-worker', () => ({
  captureOrcaJournalSessionViaWorker: worker.capture,
  parseOrcaJournalSessionViaWorker: worker.parse
}))

const candidate: SessionFileCandidate = {
  agent: 'devin',
  codexHome: null,
  file: {
    path: buildOrcaJournalSessionPath('/journal.sqlite', 'chat-1'),
    mtimeMs: 1,
    modifiedAt: new Date(1).toISOString(),
    revision: 12
  }
}

afterEach(() => {
  resetTranscriptConsumersForTests()
  vi.clearAllMocks()
})

it('skips the capture when the resuming consumer declines the read', async () => {
  registerTranscriptConsumer({
    resumableCursor: () => ({ byteOffset: 12, prefixHash: 'stored' }),
    beginRead: () => null
  })
  worker.parse.mockResolvedValue(null)
  await readOrcaJournalTranscript({ candidate, platform: 'darwin', allowResume: true })
  expect(worker.capture).not.toHaveBeenCalled()
  expect(worker.parse).toHaveBeenCalledTimes(1)
})

it('restarts the read as a replacement when the worker finds the prefix changed', async () => {
  const starts: Pick<TranscriptReadStart, 'mode' | 'previousByteOffset'>[] = []
  const outcomes: TranscriptReadOutcome[] = []
  const texts: string[] = []
  registerTranscriptConsumer({
    resumableCursor: () => ({ byteOffset: 10, prefixHash: 'stored' }),
    beginRead: (start) => {
      starts.push({ mode: start.mode, previousByteOffset: start.previousByteOffset })
      return {
        message: (message) => texts.push(message.text),
        finish: (outcome) => outcomes.push(outcome)
      }
    }
  })
  worker.capture.mockResolvedValue({
    session: null,
    messages: [{ role: 'user', text: 'edited', timestamp: null }],
    mode: 'replace',
    committedSequence: 12,
    prefixHash: 'fresh'
  })
  await readOrcaJournalTranscript({ candidate, platform: 'darwin', allowResume: true })
  expect(worker.capture).toHaveBeenCalledWith(
    expect.objectContaining({ resume: { afterSequence: 10, prefixHash: 'stored' } })
  )
  expect(starts).toEqual([
    { mode: 'append', previousByteOffset: 10 },
    { mode: 'replace', previousByteOffset: 0 }
  ])
  expect(
    outcomes.map(({ cancelled, byteOffset, prefixHash }) => [cancelled, byteOffset, prefixHash])
  ).toEqual([
    [true, 0, undefined],
    [undefined, 12, 'fresh']
  ])
  expect(texts).toEqual(['edited'])
})
