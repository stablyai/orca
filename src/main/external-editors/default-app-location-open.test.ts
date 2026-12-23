import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'

const { getAppInfo, runProcess, openPathWithSystemDefault } = vi.hoisted(() => ({
  getAppInfo: vi.fn(),
  runProcess: vi.fn<(spec: ProcessSpec) => Promise<ProcessResult>>(),
  openPathWithSystemDefault: vi.fn()
}))

vi.mock('electron', () => ({ app: { getApplicationInfoForProtocol: getAppInfo } }))
vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('../system-default-open-path', () => ({ openPathWithSystemDefault }))

import { openPathInDefaultApp } from './default-app-location-open'

const REAL_PLATFORM = process.platform
const LOCATION = { line: 42, column: 7 }
const CURSOR_BUNDLE_ID = 'com.todesktop.230313mzl4w4u92'

function mockPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

function processResult(code: number, stdout: string): ProcessResult {
  return { code, signal: null, stdout, stderr: '', timedOut: false }
}

function callsTo(program: string): ProcessSpec[] {
  return runProcess.mock.calls.map(([spec]) => spec).filter((spec) => spec.program === program)
}

describe('open-at-line default app matching', () => {
  beforeEach(() => {
    mockPlatform('darwin')
    openPathWithSystemDefault.mockResolvedValue('opened-by-fallback')
  })

  afterEach(() => {
    mockPlatform(REAL_PLATFORM)
    vi.resetAllMocks()
  })

  it('recognizes a renamed Cursor install by its bundle id and keeps line/column', async () => {
    getAppInfo.mockResolvedValue({
      path: '/Applications/Grok Build.app',
      name: 'Grok Build',
      icon: {}
    })
    runProcess.mockResolvedValue(processResult(0, CURSOR_BUNDLE_ID))

    await expect(openPathInDefaultApp('/tmp/a.ts', LOCATION)).resolves.toBe('')

    const opens = callsTo('/usr/bin/open')
    expect(opens).toHaveLength(1)
    expect(opens[0].args).toEqual([
      '-n',
      '-g',
      '-a',
      '/Applications/Grok Build.app',
      '--args',
      '--goto',
      '/tmp/a.ts:42:7'
    ])
    expect(openPathWithSystemDefault).not.toHaveBeenCalled()
  })

  it('keeps the known-name fast path and does not spawn PlistBuddy for it', async () => {
    getAppInfo.mockResolvedValue({
      path: '/Applications/Cursor.app',
      name: 'Cursor',
      icon: {}
    })
    runProcess.mockResolvedValue(processResult(0, ''))

    await expect(openPathInDefaultApp('/tmp/a.ts', LOCATION)).resolves.toBe('')

    expect(callsTo('/usr/bin/open')).toHaveLength(1)
    expect(callsTo('/usr/libexec/PlistBuddy')).toHaveLength(0)
    expect(openPathWithSystemDefault).not.toHaveBeenCalled()
  })

  it('falls back to the system default open for a foreign bundle id', async () => {
    getAppInfo.mockResolvedValue({
      path: '/Applications/Foreign.app',
      name: 'Foreign',
      icon: {}
    })
    runProcess.mockResolvedValue(processResult(0, 'com.example.foreign'))

    await expect(openPathInDefaultApp('/tmp/a.ts', LOCATION)).resolves.toBe('opened-by-fallback')

    expect(callsTo('/usr/libexec/PlistBuddy')).toHaveLength(1)
    expect(callsTo('/usr/bin/open')).toHaveLength(0)
    expect(openPathWithSystemDefault).toHaveBeenCalledTimes(1)
    expect(openPathWithSystemDefault).toHaveBeenCalledWith('/tmp/a.ts')
  })

  it('falls back to the system default open when the bundle id cannot be read', async () => {
    getAppInfo.mockResolvedValue({
      path: '/Applications/Grok Build.app',
      name: 'Grok Build',
      icon: {}
    })
    runProcess.mockRejectedValue(new Error('PlistBuddy missing'))

    await expect(openPathInDefaultApp('/tmp/a.ts', LOCATION)).resolves.toBe('opened-by-fallback')

    expect(callsTo('/usr/bin/open')).toHaveLength(0)
    expect(openPathWithSystemDefault).toHaveBeenCalledTimes(1)
  })
})
