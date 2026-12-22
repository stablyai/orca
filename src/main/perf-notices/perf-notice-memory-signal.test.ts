import { afterEach, expect, it, vi } from 'vitest'
import { isMemoryUnderPressure } from '../../shared/diagnostics/perf-notice-signals'

vi.mock('electron', () => ({ webContents: {} }))
vi.mock('../browser/guest-lifecycle/manager/browser-manager', () => ({ browserManager: {} }))

const KB = 1024
const MIB = 1024 * KB
const GB = 1024 * MIB
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
const memoryDescriptor = Object.getOwnPropertyDescriptor(process, 'getSystemMemoryInfo')

const emptyStore = {
  getSettings: () => ({ workspaceDir: '/tmp/orca-memory-signal-fixture', nestWorkspaces: false }),
  getRepos: () => [],
  getAllWorktreeMetaForHost: () => ({})
}

function stubSystemMemory(platform: string, info: Record<string, number>): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  Object.defineProperty(process, 'getSystemMemoryInfo', {
    configurable: true,
    writable: true,
    value: () => info
  })
}

afterEach(() => {
  if (platformDescriptor) {
    Object.defineProperty(process, 'platform', platformDescriptor)
  }
  if (memoryDescriptor) {
    Object.defineProperty(process, 'getSystemMemoryInfo', memoryDescriptor)
  } else {
    Reflect.deleteProperty(process, 'getSystemMemoryInfo')
  }
})

it('keeps valid swap when physical availability is unavailable', async () => {
  stubSystemMemory('linux', {
    total: (16 * GB) / KB,
    available: Number.NaN,
    swapTotal: (8 * GB) / KB,
    swapFree: (100 * MIB) / KB
  })
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')

  const signals = await readPerfNoticeSignals(emptyStore)

  expect(signals.memory).toEqual({
    availableBytes: null,
    totalBytes: 16 * GB,
    swapTotalBytes: 8 * GB,
    swapFreeBytes: 100 * 1024 ** 2
  })
  expect(isMemoryUnderPressure(signals.memory)).toBe(true)
})

it('keeps Windows commit headroom when physical free memory is unavailable', async () => {
  stubSystemMemory('win32', {
    total: (32 * GB) / KB,
    free: Number.NaN,
    swapTotal: (16_384 * MIB) / KB,
    swapFree: (180 * MIB) / KB
  })
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')

  const signals = await readPerfNoticeSignals(emptyStore)

  expect(signals.memory).toEqual({
    availableBytes: null,
    totalBytes: 32 * GB,
    swapTotalBytes: 16 * GB,
    swapFreeBytes: 180 * 1024 ** 2
  })
  expect(isMemoryUnderPressure(signals.memory)).toBe(true)
})

it('returns no memory signal when every reading is invalid', async () => {
  stubSystemMemory('linux', {
    total: Number.NaN,
    available: Number.NaN,
    swapTotal: 0,
    swapFree: 0
  })
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')

  const signals = await readPerfNoticeSignals(emptyStore)

  expect(signals.memory).toBeNull()
  expect(isMemoryUnderPressure(signals.memory)).toBe(false)
})

it('returns no memory signal when swap fields are invalid and physical is unavailable', async () => {
  stubSystemMemory('linux', {
    total: (16 * GB) / KB,
    available: Number.NaN,
    swapTotal: (8 * GB) / KB,
    swapFree: (16 * GB) / KB
  })
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')

  const signals = await readPerfNoticeSignals(emptyStore)

  expect(signals.memory).toBeNull()
})
