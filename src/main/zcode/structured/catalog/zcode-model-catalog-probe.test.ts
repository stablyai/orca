import { existsSync } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodeTimersPromises from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { zcodeStorageHome } from '../launch/zcode-session-storage'
import { createZcodeModelCatalogProbe } from './zcode-model-catalog-probe'

const mocks = vi.hoisted(
  (): {
    actualRm: typeof NodeFsPromises.rm | null
    rm: ReturnType<typeof vi.fn<typeof NodeFsPromises.rm>>
    resolveZcodeAppServer: ReturnType<typeof vi.fn>
    createZcodeAppServerConnection: ReturnType<typeof vi.fn>
    closeDisposableZcodeServer: ReturnType<typeof vi.fn>
    delay: ReturnType<typeof vi.fn<() => Promise<undefined>>>
  } => ({
    actualRm: null,
    rm: vi.fn<typeof NodeFsPromises.rm>(),
    resolveZcodeAppServer: vi.fn(),
    createZcodeAppServerConnection: vi.fn(),
    closeDisposableZcodeServer: vi.fn(),
    delay: vi.fn(async () => undefined)
  })
)

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  mocks.actualRm = actual.rm
  return { ...actual, rm: mocks.rm }
})

vi.mock('node:timers/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeTimersPromises>()
  return { ...actual, setTimeout: mocks.delay }
})

vi.mock('../launch/zcode-app-server-launch', () => ({
  resolveZcodeAppServer: mocks.resolveZcodeAppServer
}))

vi.mock('../../app-server/zcode-app-server-connection', () => ({
  createZcodeAppServerConnection: mocks.createZcodeAppServerConnection,
  closeDisposableZcodeServer: mocks.closeDisposableZcodeServer
}))

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: resource locked`), { code })
}

function makeProbe() {
  return createZcodeModelCatalogProbe({
    resolveEnvironment: async () => ({})
  })
}

function makeConnection(
  requestImpl: () => Promise<Record<string, unknown>> = async () => ({
    settings: {
      model: {
        current: { providerId: 'zai', modelId: 'glm-5' },
        available: [
          {
            ref: { providerId: 'zai', modelId: 'glm-5' },
            name: 'GLM 5'
          }
        ]
      }
    }
  })
) {
  return {
    pid: 1234,
    pendingWrite: false,
    closed: false,
    spawned: Promise.resolve(),
    stderrTail: () => '',
    request: vi.fn(requestImpl),
    notify: vi.fn(),
    respond: vi.fn(),
    respondWithError: vi.fn(),
    pauseReading: vi.fn(),
    resumeReading: vi.fn(),
    close: vi.fn(async () => true),
    forceClose: vi.fn(async () => true)
  }
}

describe('createZcodeModelCatalogProbe cleanup', () => {
  const accountHome = zcodeStorageHome('/tmp/account-home')
  let platformSpy: { mockRestore: () => void }
  let createdDirs: string[]

  beforeEach(() => {
    vi.clearAllMocks()
    createdDirs = []
    platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    mocks.resolveZcodeAppServer.mockResolvedValue({
      command: 'zcode',
      args: ['app-server', '--stdio'],
      runtimeKind: 'cli',
      env: {},
      envToDelete: [],
      account: null,
      unknownPreferences: []
    })
    mocks.closeDisposableZcodeServer.mockResolvedValue(undefined)
    mocks.rm.mockImplementation(async (target, options) => {
      createdDirs.push(String(target))
      await mocks.actualRm?.(target, options)
    })
  })

  afterEach(async () => {
    platformSpy.mockRestore()
    for (const dir of new Set(createdDirs)) {
      await mocks.actualRm?.(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('retries transient Windows lock errors and removes the scratch directory on success', async () => {
    let scratchDir = ''
    mocks.createZcodeAppServerConnection.mockImplementation(
      (launch: { env: Record<string, string> }) => {
        scratchDir = launch.env.ZCODE_STORAGE_DIR
        createdDirs.push(scratchDir)
        return makeConnection()
      }
    )

    const transientErrors = ['EBUSY', 'EPERM', 'ENOTEMPTY']
    let attempt = 0
    mocks.rm.mockImplementation(async (target, options) => {
      attempt += 1
      const code = transientErrors[attempt - 1]
      if (code) {
        throw fsError(code)
      }
      await mocks.actualRm?.(target, options)
    })

    const result = await makeProbe()(accountHome)

    expect(result.origin).toBe('probe')
    expect(result.models.map((model) => model.id)).toEqual(['zai/glm-5'])
    expect(attempt).toBe(4)
    expect(mocks.rm).toHaveBeenCalledWith(scratchDir, { recursive: true, force: true })
    expect(existsSync(scratchDir)).toBe(false)
    expect(mocks.closeDisposableZcodeServer).toHaveBeenCalledTimes(1)
  })

  it('retries cleanup and preserves the error when session/create fails', async () => {
    let scratchDir = ''
    const originalError = new Error('session/create failed')
    mocks.createZcodeAppServerConnection.mockImplementation(
      (launch: { env: Record<string, string> }) => {
        scratchDir = launch.env.ZCODE_STORAGE_DIR
        createdDirs.push(scratchDir)
        return makeConnection(async () => {
          throw originalError
        })
      }
    )

    let attempt = 0
    mocks.rm.mockImplementation(async (target, options) => {
      attempt += 1
      if (attempt === 1) {
        throw fsError('EBUSY')
      }
      await mocks.actualRm?.(target, options)
    })

    await expect(makeProbe()(accountHome)).rejects.toBe(originalError)
    expect(attempt).toBe(2)
    expect(existsSync(scratchDir)).toBe(false)
    expect(mocks.closeDisposableZcodeServer).toHaveBeenCalledTimes(1)
  })

  it('removes the scratch directory when createZcodeAppServerConnection throws synchronously', async () => {
    let scratchDir = ''
    const spawnError = new Error('spawn failed synchronously')
    mocks.createZcodeAppServerConnection.mockImplementation(
      (launch: { env: Record<string, string> }) => {
        scratchDir = launch.env.ZCODE_STORAGE_DIR
        createdDirs.push(scratchDir)
        throw spawnError
      }
    )

    await expect(makeProbe()(accountHome)).rejects.toBe(spawnError)
    expect(mocks.closeDisposableZcodeServer).not.toHaveBeenCalled()
    expect(mocks.rm).toHaveBeenCalledWith(scratchDir, { recursive: true, force: true })
    expect(existsSync(scratchDir)).toBe(false)
  })

  it('swallows permanent cleanup failures after bounded retries without masking the probe result', async () => {
    mocks.createZcodeAppServerConnection.mockImplementation(
      (launch: { env: Record<string, string> }) => {
        createdDirs.push(launch.env.ZCODE_STORAGE_DIR)
        return makeConnection()
      }
    )

    let attempts = 0
    mocks.rm.mockImplementation(async () => {
      attempts += 1
      throw fsError('EBUSY')
    })

    const result = await makeProbe()(accountHome)

    expect(result.origin).toBe('probe')
    expect(result.models.map((model) => model.id)).toEqual(['zai/glm-5'])
    expect(attempts).toBeGreaterThan(1)
    expect(attempts).toBeLessThanOrEqual(6)
  })

  it('swallows permanent cleanup failures without masking the original probe error', async () => {
    const originalError = new Error('session/create timed out')
    mocks.createZcodeAppServerConnection.mockImplementation(
      (launch: { env: Record<string, string> }) => {
        createdDirs.push(launch.env.ZCODE_STORAGE_DIR)
        return makeConnection(async () => {
          throw originalError
        })
      }
    )

    let attempts = 0
    mocks.rm.mockImplementation(async () => {
      attempts += 1
      throw fsError('EPERM')
    })

    await expect(makeProbe()(accountHome)).rejects.toBe(originalError)
    expect(attempts).toBeGreaterThan(1)
    expect(attempts).toBeLessThanOrEqual(6)
  })

  it('still retries cleanup when options.signal is already aborted', async () => {
    let scratchDir = ''
    const controller = new AbortController()
    const abortReason = new Error('probe cancelled')
    controller.abort(abortReason)

    mocks.createZcodeAppServerConnection.mockImplementation(
      (launch: { env: Record<string, string> }) => {
        scratchDir = launch.env.ZCODE_STORAGE_DIR
        createdDirs.push(scratchDir)
        return makeConnection(async () => {
          throw abortReason
        })
      }
    )

    let attempt = 0
    mocks.rm.mockImplementation(async (target, options) => {
      attempt += 1
      if (attempt === 1) {
        throw fsError('EBUSY')
      }
      await mocks.actualRm?.(target, options)
    })

    await expect(makeProbe()(accountHome, { signal: controller.signal })).rejects.toBe(abortReason)
    expect(attempt).toBe(2)
    expect(existsSync(scratchDir)).toBe(false)
    expect(mocks.closeDisposableZcodeServer).toHaveBeenCalledTimes(1)
  })
})
