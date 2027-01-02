import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { DICTATION_CLEANUP_TIMEOUT_MS } from '#shared/speech/dictation/dictation-cleanup'
import {
  cancelDictationCleanup,
  cleanUpDictatedText,
  type DictationCleanupDeps
} from './dictation-cleanup-service'

const mkdirMock = vi.hoisted(() =>
  vi.fn<(path: string, options?: { recursive?: boolean }) => Promise<string | undefined>>()
)
const generateDictationCleanupMock = vi.hoisted(() => vi.fn())

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  mkdir: mkdirMock
}))

vi.mock('../text-generation/requests/dictation-cleanup-generation-request', () => ({
  generateDictationCleanup: generateDictationCleanupMock
}))

const deps: DictationCleanupDeps = {
  getSettings: () => ({
    defaultTuiAgent: 'claude',
    voice: {
      ...getDefaultVoiceSettings(),
      enabled: true,
      aiCleanup: true,
      aiCleanupConsentAgent: 'claude'
    }
  }),
  getAgentEnvResolvers: () => undefined
}

async function flushMicrotasks(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await Promise.resolve()
  }
}

describe('dictation cleanup cancellation during folder creation', () => {
  afterEach(() => {
    mkdirMock.mockReset()
    generateDictationCleanupMock.mockReset()
    vi.useRealTimers()
  })

  it('skipping during mkdir settles immediately and does not start generation', async () => {
    const mkdirStarted = Promise.withResolvers<void>()
    const mkdirDone = Promise.withResolvers<string | undefined>()
    mkdirMock.mockImplementationOnce(() => {
      mkdirStarted.resolve()
      return mkdirDone.promise
    })

    const cleanup = cleanUpDictatedText(
      { text: 'hello world', terms: [], requestId: 'req-skip' },
      deps
    )
    await mkdirStarted.promise

    cancelDictationCleanup('req-skip')

    await expect(cleanup).resolves.toEqual({ status: 'canceled' })
    mkdirDone.resolve('/tmp/orca-dictation-cleanup')
    await flushMicrotasks()
    expect(generateDictationCleanupMock).not.toHaveBeenCalled()
  })

  it('timing out during mkdir settles immediately without starting generation or unhandled rejection', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const mkdirStarted = Promise.withResolvers<void>()
    const mkdirDone = Promise.withResolvers<string | undefined>()
    mkdirMock.mockImplementationOnce(() => {
      mkdirStarted.resolve()
      return mkdirDone.promise
    })

    const cleanup = cleanUpDictatedText({ text: 'hello world', terms: [] }, deps)
    await mkdirStarted.promise

    await vi.advanceTimersByTimeAsync(DICTATION_CLEANUP_TIMEOUT_MS)

    await expect(cleanup).resolves.toEqual({ status: 'timed-out' })
    mkdirDone.reject(new Error('EACCES'))
    await flushMicrotasks()
    expect(generateDictationCleanupMock).not.toHaveBeenCalled()
  })
})
