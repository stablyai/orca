import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as TraditionalChinese from '../../shared/speech/dictation/dictation-traditional-chinese'
import { MAX_STT_SESSIONS } from './stt-session-state'
import { ModelManager } from './model-manager'
import { SttService, type SttEvent } from './stt-service'

// Holds the Traditional Chinese tables back until a test releases them.
const tables: { loaded: Promise<void>; release: () => void; reset: () => void } = vi.hoisted(() => {
  const gate = {
    loaded: Promise.resolve(),
    release: (): void => {},
    reset: (): void => {
      const { promise, resolve } = Promise.withResolvers<void>()
      gate.loaded = promise
      gate.release = resolve
    }
  }
  return gate
})

vi.mock('../../shared/speech/dictation/dictation-traditional-chinese', async (importOriginal) => {
  const actual = await importOriginal<typeof TraditionalChinese>()
  return {
    ...actual,
    loadTraditionalChineseConverter: () =>
      tables.loaded.then(() => actual.loadTraditionalChineseConverter())
  }
})

// A cloud model starts without a recognizer process and sends nothing until audio arrives.
const CLOUD_MODEL = 'openai-gpt-transcribe'
const TRADITIONAL = { dictationLanguage: 'zh-Hant' }

function createService(): SttService {
  const models = new ModelManager(
    mkdtempSync(join(tmpdir(), 'stt-service-')),
    () => {
      throw new Error('no downloads in this test')
    },
    async () => true
  )
  return new SttService(models, () => {
    throw new Error('no recognizer process in this test')
  })
}

// Each stop runs while the tables are still held back, after the start call registered its session.
describe('SttService while the Traditional Chinese tables load', () => {
  beforeEach(() => tables.reset())

  it('a stop during the load keeps the start from becoming active', async () => {
    const service = createService()
    const events: SttEvent[] = []
    const start = service.startDictation(
      CLOUD_MODEL,
      (event) => events.push(event),
      [],
      'desktop',
      TRADITIONAL
    )
    const outcome = start.then(
      () => 'started',
      (error: Error) => error.message
    )
    await service.stopDictation('desktop', { discard: true })
    tables.release()
    await expect(outcome).resolves.toBe('dictation_canceled')
    expect(events).toEqual([])
  })

  it('a canceled start does not keep one of the session slots', async () => {
    const service = createService()
    const canceled = service
      .startDictation(CLOUD_MODEL, () => {}, [], 'phone-0', TRADITIONAL)
      .catch(() => undefined)
    await service.stopDictation('phone-0', { discard: true })
    tables.release()
    await canceled
    const owners = Array.from({ length: MAX_STT_SESSIONS }, (_, index) => `phone-${index + 1}`)
    await expect(
      Promise.all(
        owners.map((owner) => service.startDictation(CLOUD_MODEL, () => {}, [], owner, TRADITIONAL))
      )
    ).resolves.toHaveLength(MAX_STT_SESSIONS)
  })
})
