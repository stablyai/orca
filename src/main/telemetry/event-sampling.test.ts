import { afterEach, describe, expect, it } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import {
  isHealthSampled,
  noteTelemetryEventQueued,
  resetEventSamplingForSession,
  telemetryEventSampleRate
} from './event-sampling'
import { classifyDeletedChatsDiscardFailure } from './deleted-chats-telemetry'
import { journalReaderStartTimeoutError } from '../native-chat/agent-session-journal/journal-sql-failure'
import {
  JournalIndeterminateWriteError,
  journalWriterExitedError
} from '../native-chat/agent-session-journal/sql-writer/journal-sql-owner-worker'

function findInstallId(sampled: boolean): string {
  for (let i = 0; i < 10_000; i += 1) {
    const id = `install-health-sample-${i}`
    if (isHealthSampled(id) === sampled) {
      return id
    }
  }
  throw new Error(`could not find installId with sampled=${String(sampled)}`)
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleted_chats_discard dedupe never reads Store.
const unusedStore = {} as Store

describe('health sampling and deleted_chats_discard gating', () => {
  afterEach(() => {
    resetEventSamplingForSession()
  })

  it('keeps isHealthSampled deterministic per install at ~5% and gates deleted_chats_discard once per stage and reason', () => {
    expect(isHealthSampled(undefined)).toBe(false)
    expect(isHealthSampled('')).toBe(false)

    let sampledCount = 0
    for (let i = 0; i < 2_000; i += 1) {
      const id = `install-${i}`
      const first = isHealthSampled(id)
      expect(isHealthSampled(id)).toBe(first)
      if (first) {
        sampledCount += 1
      }
    }
    expect(sampledCount).toBeGreaterThan(60)
    expect(sampledCount).toBeLessThan(140)

    const sampledId = findInstallId(true)
    const unsampledId = findInstallId(false)
    const failProps = {
      chats_bucket: '0',
      bytes_bucket: 'lt_10mb',
      failed: true,
      stage: 'find',
      failure_reason: 'reader_start_timeout',
      sample_rate: 0.05,
      elapsed_ms_bucket: 'lt_1s'
    }

    expect(
      telemetryEventSampleRate('deleted_chats_discard', failProps, 0, () => ({
        installId: unsampledId,
        optedIn: true,
        existedBeforeTelemetryRelease: false
      }))
    ).toBe(0)

    const sampledTelemetry = () => ({
      installId: sampledId,
      optedIn: true,
      existedBeforeTelemetryRelease: false
    })
    expect(telemetryEventSampleRate('deleted_chats_discard', failProps, 0, sampledTelemetry)).toBe(
      1
    )
    noteTelemetryEventQueued('deleted_chats_discard', failProps, 0, unusedStore)
    expect(telemetryEventSampleRate('deleted_chats_discard', failProps, 0, sampledTelemetry)).toBe(
      0
    )

    // A different reason or a successful pass still emits.
    expect(
      telemetryEventSampleRate(
        'deleted_chats_discard',
        { ...failProps, failure_reason: 'reader_stopped' },
        0,
        sampledTelemetry
      )
    ).toBe(1)
    expect(
      telemetryEventSampleRate(
        'deleted_chats_discard',
        { ...failProps, failed: false, stage: undefined, failure_reason: undefined },
        0,
        sampledTelemetry
      )
    ).toBe(1)

    resetEventSamplingForSession()
    expect(telemetryEventSampleRate('deleted_chats_discard', failProps, 0, sampledTelemetry)).toBe(
      1
    )
  })

  it('classifies discard failures by error class/code only, never message text', () => {
    expect(classifyDeletedChatsDiscardFailure('find', journalReaderStartTimeoutError())).toBe(
      'reader_start_timeout'
    )
    expect(
      classifyDeletedChatsDiscardFailure(
        'delete',
        Object.assign(new Error('full'), { code: 'ENOSPC' })
      )
    ).toBe('disk_full')
    expect(
      classifyDeletedChatsDiscardFailure(
        'delete',
        Object.assign(new Error('busy'), { code: 'ERR_SQLITE_ERROR', errcode: 5 })
      )
    ).toBe('database_busy')
    expect(
      classifyDeletedChatsDiscardFailure(
        'delete',
        Object.assign(new Error('io'), { code: 'ERR_SQLITE_ERROR', errcode: 10 })
      )
    ).toBe('disk_error')
    expect(
      classifyDeletedChatsDiscardFailure(
        'find',
        Object.assign(new Error('oom'), { code: 'ERR_SQLITE_ERROR', errcode: 7 })
      )
    ).toBe('unexpected')
    expect(
      classifyDeletedChatsDiscardFailure(
        'delete',
        Object.assign(new Error('oom'), { code: 'ERR_SQLITE_ERROR', errcode: 7 })
      )
    ).toBe('unexpected')
    expect(
      classifyDeletedChatsDiscardFailure(
        'delete',
        Object.assign(new Error('corrupt'), { code: 'ERR_SQLITE_ERROR', errcode: 11 })
      )
    ).toBe('database_damaged')
    expect(
      classifyDeletedChatsDiscardFailure('delete', new JournalIndeterminateWriteError('exited'))
    ).toBe('writer_stopped')
    expect(classifyDeletedChatsDiscardFailure('delete', journalWriterExitedError(1))).toBe(
      'writer_stopped'
    )
    expect(
      classifyDeletedChatsDiscardFailure('delete', new Error('journal SQL owner exited (1)'))
    ).toBe('unexpected')
    expect(classifyDeletedChatsDiscardFailure('find', new Error('SQLITE_BUSY ENOSPC'))).toBe(
      'reader_stopped'
    )
    expect(classifyDeletedChatsDiscardFailure('delete', new Error('SQLITE_BUSY ENOSPC'))).toBe(
      'unexpected'
    )
  })
})
