import { EventEmitter } from 'node:events'
import type * as NodeFs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CollectedBundle } from '../observability/bundle'
import type { IpcHandleListener } from './lazy-ipc-handle-group'
import type { IpcMainInvokeEvent } from 'electron'

const {
  mkdirSyncMock,
  writeFileSyncMock,
  unlinkSyncMock,
  showMessageBoxMock,
  openPathMock,
  spawnProcessMock,
  collectDiagnosticBundleMock,
  deleteDiagnosticBundleMock,
  getDiagnosticsStatusMock,
  uploadDiagnosticBundleMock
} = vi.hoisted(() => ({
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  unlinkSyncMock: vi.fn(),
  showMessageBoxMock: vi.fn(),
  openPathMock: vi.fn(),
  spawnProcessMock: vi.fn(),
  collectDiagnosticBundleMock: vi.fn(),
  deleteDiagnosticBundleMock: vi.fn(),
  getDiagnosticsStatusMock: vi.fn(),
  uploadDiagnosticBundleMock: vi.fn()
}))

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof NodeFs>('node:fs')
  return {
    ...actual,
    existsSync: () => true,
    mkdirSync: mkdirSyncMock,
    writeFileSync: writeFileSyncMock,
    unlinkSync: unlinkSyncMock
  }
})

vi.mock('@orca/process-host', () => ({ spawnProcess: spawnProcessMock }))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '1.2.3-test' },
  dialog: { showMessageBox: showMessageBoxMock },
  ipcMain: { handle: vi.fn() },
  shell: { openPath: openPathMock }
}))

vi.mock('../observability', () => ({
  collectDiagnosticBundle: collectDiagnosticBundleMock,
  deleteDiagnosticBundle: deleteDiagnosticBundleMock,
  getDiagnosticsStatus: getDiagnosticsStatusMock,
  uploadDiagnosticBundle: uploadDiagnosticBundleMock
}))

vi.mock('../observability/diagnostic-upload-endpoint', () => ({
  resolveDiagnosticOrcaChannel: () => 'dev',
  resolveDiagnosticTokenEndpoint: () => 'https://example.invalid/token'
}))

import { registerDiagnosticsHandlers } from './diagnostics'

function makeBundle(overrides: Partial<CollectedBundle> = {}): CollectedBundle {
  return {
    bundleSubmissionId: 'bundleabcdefghijklmnop',
    payload: '{"type":"meta"}\n',
    bytes: 16,
    spanCount: 1,
    ...overrides
  }
}

describe('diagnostics preview-open gate on Linux', () => {
  let hostPlatform: PropertyDescriptor | undefined
  let handlers: Map<string, IpcHandleListener>

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers never inspect the invoke event.
  const invoke = (channel: string, ...args: unknown[]) =>
    handlers.get(channel)?.({} as IpcMainInvokeEvent, ...args)

  beforeEach(() => {
    hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    spawnProcessMock.mockReset()
    mkdirSyncMock.mockReset()
    writeFileSyncMock.mockReset()
    unlinkSyncMock.mockReset()
    showMessageBoxMock.mockReset().mockResolvedValue({ response: 0 })
    openPathMock.mockReset().mockResolvedValue('')
    collectDiagnosticBundleMock.mockReset()
    deleteDiagnosticBundleMock.mockReset()
    getDiagnosticsStatusMock.mockReset().mockReturnValue({ bundleEnabled: true })
    uploadDiagnosticBundleMock
      .mockReset()
      .mockResolvedValue({ ticketId: 'TKT-1', uploadedAt: '2026-01-01T00:00:00Z' })

    handlers = new Map<string, IpcHandleListener>()
    registerDiagnosticsHandlers({
      handle: (channel, listener) => handlers.set(channel, listener)
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    if (hostPlatform) {
      Object.defineProperty(process, 'platform', hostPlatform)
    }
  })

  it.each(['success', 'nonzero', 'missing', 'pending'] as const)(
    'keeps the Linux preview gate accurate for a %s launcher',
    async (outcome) => {
      vi.useFakeTimers()
      Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
      spawnProcessMock.mockImplementationOnce(() => {
        const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
        queueMicrotask(() => {
          if (outcome === 'missing') {
            child.emit('error', new Error('spawn xdg-open ENOENT'))
          } else if (outcome !== 'pending') {
            child.emit('exit', outcome === 'success' ? 0 : 1, null)
          }
        })
        return child
      })
      const bundle = makeBundle({ bundleSubmissionId: 'linuxbundleabcdefghijklmnop' })
      collectDiagnosticBundleMock.mockReturnValue(bundle)
      await invoke('diagnostics:collectBundle', 30)
      const preview = invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
      const assertion =
        outcome === 'success'
          ? expect(preview).resolves.toBeUndefined()
          : expect(preview).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(1_500)
      await assertion
      expect(spawnProcessMock).toHaveBeenCalledWith(
        expect.objectContaining({
          args: [expect.stringContaining(`${bundle.bundleSubmissionId}.ndjson`)]
        })
      )
      expect(openPathMock).not.toHaveBeenCalled()
      if (outcome !== 'success') {
        await expect(invoke('diagnostics:uploadBundle', bundle.bundleSubmissionId)).rejects.toThrow(
          /open.*review file/
        )
        expect(showMessageBoxMock).not.toHaveBeenCalled()
        expect(uploadDiagnosticBundleMock).not.toHaveBeenCalled()
      }
    }
  )

  it('recovers a late successful Linux open without launching another copy', async () => {
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
    spawnProcessMock.mockReturnValue(child)
    const bundle = makeBundle({ bundleSubmissionId: 'latebundleabcdefghijklmnop' })
    collectDiagnosticBundleMock.mockReturnValue(bundle)
    await invoke('diagnostics:collectBundle', 30)
    const rejected = expect(
      invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
    ).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(1_500)
    await rejected
    await expect(invoke('diagnostics:uploadBundle', bundle.bundleSubmissionId)).rejects.toThrow(
      /open.*review file/
    )
    child.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(0)
    await expect(
      invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
    ).resolves.toBeUndefined()
    expect(spawnProcessMock).toHaveBeenCalledOnce()
    await invoke('diagnostics:uploadBundle', bundle.bundleSubmissionId)
    expect(showMessageBoxMock).toHaveBeenCalledOnce()
    expect(uploadDiagnosticBundleMock).toHaveBeenCalledOnce()
  })

  it('invalidates a late Linux open once a newer retry succeeds', async () => {
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const childA = Object.assign(new EventEmitter(), { unref: vi.fn() })
    const childB = Object.assign(new EventEmitter(), { unref: vi.fn() })
    const childC = Object.assign(new EventEmitter(), { unref: vi.fn() })
    spawnProcessMock
      .mockReturnValueOnce(childA)
      .mockReturnValueOnce(childB)
      .mockReturnValueOnce(childC)
    const bundle = makeBundle({ bundleSubmissionId: 'retryraceabcdefghijklmnop' })
    collectDiagnosticBundleMock.mockReturnValue(bundle)
    await invoke('diagnostics:collectBundle', 30)

    const attemptA = expect(
      invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
    ).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(1_500)
    await attemptA

    const attemptB = invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
    childA.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(0)
    childB.emit('exit', 0, null)
    await expect(attemptB).resolves.toBeUndefined()

    const attemptC = invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
    expect(spawnProcessMock).toHaveBeenCalledTimes(3)
    childC.emit('exit', 0, null)
    await expect(attemptC).resolves.toBeUndefined()
  })

  it('continues to reopen a preview after an acknowledged successful launch', async () => {
    const bundle = makeBundle({ bundleSubmissionId: 'reopenbundleabcdefghijklmnop' })
    collectDiagnosticBundleMock.mockReturnValue(bundle)
    await invoke('diagnostics:collectBundle', 30)
    await invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
    await invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
    expect(openPathMock).toHaveBeenCalledTimes(2)
  })

  it('releases a discarded preview while its detached opener is still running', async () => {
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
    spawnProcessMock.mockReturnValue(child)
    let bundle: CollectedBundle | null = makeBundle({
      bundleSubmissionId: 'gcpreviewabcdefghijklmnop'
    })
    const bundleId = bundle.bundleSubmissionId
    const reference = new WeakRef(bundle)
    collectDiagnosticBundleMock.mockReturnValue(bundle)
    await invoke('diagnostics:collectBundle', 30)
    const rejected = expect(invoke('diagnostics:openBundlePreview', bundleId)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(1_500)
    await rejected
    await invoke('diagnostics:discardBundlePreview', bundleId)
    collectDiagnosticBundleMock.mockReset()
    bundle = null
    if (!global.gc) {
      throw new Error('Run this retention test with --expose-gc')
    }
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await vi.advanceTimersByTimeAsync(0)
      global.gc()
    }
    expect(reference.deref()).toBeUndefined()
    expect(child.listenerCount('exit')).toBe(1)
    child.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(0)
    await expect(invoke('diagnostics:uploadBundle', bundleId)).rejects.toThrow(/expired/)
  })

  it('does not credit a replacement bundle for an old launcher success', async () => {
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
    spawnProcessMock.mockReturnValue(child)
    const bundle = makeBundle({ bundleSubmissionId: 'replacebundleabcdefghijklmnop' })
    collectDiagnosticBundleMock.mockReturnValue(bundle)
    await invoke('diagnostics:collectBundle', 30)
    const rejected = expect(
      invoke('diagnostics:openBundlePreview', bundle.bundleSubmissionId)
    ).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(1_500)
    await rejected
    await invoke('diagnostics:collectBundle', 30)
    child.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(0)
    await expect(invoke('diagnostics:uploadBundle', bundle.bundleSubmissionId)).rejects.toThrow(
      /open.*review file/
    )
    expect(showMessageBoxMock).not.toHaveBeenCalled()
    expect(uploadDiagnosticBundleMock).not.toHaveBeenCalled()
  })
})
