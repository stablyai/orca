import { mkdirSync, mkdtempSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as TraditionalChinese from '../../shared/speech/dictation/dictation-traditional-chinese'
import { CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR } from '../../shared/speech/dictation/host-dictation-error-messages'
import { getCatalogModel } from './model-catalog'
import { MAX_STT_SESSIONS } from './stt-session-state'
import { ModelManager } from './model-manager'
import { SttService, type SttEvent } from './stt-service'
import { STT_WORKER_EXITED_ERROR, SttWorkerChildProcess } from './stt-worker-process'

// Holds the Traditional Chinese tables back until a test releases them; `cached` lets a start see them loaded.
const tables: {
  loaded: Promise<void>
  cached: boolean
  release: () => void
  reset: () => void
} = vi.hoisted(() => {
  const gate = {
    loaded: Promise.resolve(),
    cached: false,
    release: (): void => {},
    reset: (): void => {
      const { promise, resolve } = Promise.withResolvers<void>()
      gate.loaded = promise
      gate.cached = false
      gate.release = resolve
    }
  }
  return gate
})

const team: { blocksCloudVoice: boolean } = vi.hoisted(() => ({ blocksCloudVoice: false }))

vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  isTeamFeatureBlocked: () => team.blocksCloudVoice
}))

vi.mock('./stt-worker-paths', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSpeechEngineModulesDir: () => tmpdir()
}))

vi.mock('../../shared/speech/dictation/dictation-traditional-chinese', async (importOriginal) => {
  const actual = await importOriginal<typeof TraditionalChinese>()
  return {
    ...actual,
    loadTraditionalChineseConverter: () =>
      tables.loaded.then(() => actual.loadTraditionalChineseConverter()),
    loadedTraditionalChineseConverter: () =>
      tables.cached ? actual.loadedTraditionalChineseConverter() : undefined
  }
})

// A cloud model starts without a recognizer process and sends nothing until audio arrives.
const CLOUD_MODEL = 'openai-gpt-transcribe'
const TRADITIONAL = { dictationLanguage: 'zh-Hant' }

const LOCAL_MODEL = 'whisper-tiny'

// Workers the service spawned, so a test can make one ready or exit.
const workers: SttWorkerChildProcess[] = []

function createService(): SttService {
  const models = new ModelManager(
    mkdtempSync(join(tmpdir(), 'stt-service-')),
    () => {
      throw new Error('no downloads in this test')
    },
    async () => true
  )
  // The local model's files, at their listed sizes, so the model counts as downloaded.
  const modelDir = models.getModelDir(LOCAL_MODEL)
  mkdirSync(modelDir, { recursive: true })
  for (const { name, sizeBytes } of getCatalogModel(LOCAL_MODEL)?.downloadFiles ?? []) {
    writeFileSync(join(modelDir, name), '')
    truncateSync(join(modelDir, name), sizeBytes)
  }
  return new SttService(models, () => {
    const worker = new SttWorkerChildProcess({ send: () => {}, kill: () => {} })
    workers.push(worker)
    return worker
  })
}

// Each stop runs while the tables are still held back, after the start call registered its session.
describe('SttService while the Traditional Chinese tables load', () => {
  beforeEach(() => tables.reset())
  afterEach(() => {
    team.blocksCloudVoice = false
    vi.restoreAllMocks()
  })

  it('refuses a cloud start the team blocks before preparing anything, while the tables load', async () => {
    const service = createService()
    team.blocksCloudVoice = true
    const getModelState = vi.spyOn(ModelManager.prototype, 'getModelState')
    const events: SttEvent[] = []
    const sink = (event: SttEvent): number => events.push(event)
    await expect(
      service.startDictation(CLOUD_MODEL, sink, [], 'desktop', TRADITIONAL)
    ).rejects.toThrow(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
    expect(getModelState).not.toHaveBeenCalled()
    expect(events).toEqual([])
    // Nothing of the refused start is left: the same owner starts afresh once the team allows it.
    team.blocksCloudVoice = false
    tables.release()
    await service.startDictation(CLOUD_MODEL, sink, [], 'desktop', TRADITIONAL)
    expect(events).toEqual([{ type: 'ready' }])
  })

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

  it('a recognizer that exits during the load fails the start and frees its slot', async () => {
    const service = createService()
    workers.length = 0
    const events: SttEvent[] = []
    const outcome = service
      .startDictation(LOCAL_MODEL, (event) => events.push(event), [], 'desktop', TRADITIONAL)
      .then(
        () => 'started',
        (error: Error) => error.message
      )
    await vi.waitFor(() => expect(workers).toHaveLength(1))
    workers[0].receiveMessage({ type: 'ready' })
    // The recognizer's readiness settles first; it exits while the tables are still loading.
    await new Promise((resolve) => setTimeout(resolve, 0))
    workers[0].receiveExit(1)
    tables.release()
    await expect(outcome).resolves.toBe(STT_WORKER_EXITED_ERROR)
    expect(events).toEqual([])
    const owners = Array.from({ length: MAX_STT_SESSIONS }, (_, index) => `phone-${index}`)
    await expect(
      Promise.all(
        owners.map((owner) => service.startDictation(CLOUD_MODEL, () => {}, [], owner, TRADITIONAL))
      )
    ).resolves.toHaveLength(MAX_STT_SESSIONS)
  })

  it('an active session switches to the Traditional sink without waiting once the tables are loaded', async () => {
    tables.release()
    const service = createService()
    await service.startDictation(CLOUD_MODEL, () => {}, [], 'desktop', { dictationLanguage: 'zh' })
    await service.startDictation(CLOUD_MODEL, () => {}, [], 'warm-up', TRADITIONAL)
    tables.cached = true
    const events: SttEvent[] = []
    void service.startDictation(
      CLOUD_MODEL,
      (event) => events.push(event),
      [],
      'desktop',
      TRADITIONAL
    )
    expect(events).toEqual([{ type: 'ready' }])
  })
})
