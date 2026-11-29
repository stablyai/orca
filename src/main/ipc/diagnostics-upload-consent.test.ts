import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener } from './lazy-ipc-handle-group'

const state = vi.hoisted(() => ({
  bundleEnabled: true,
  nextBundle: 0,
  upload: vi.fn(async () => ({ ticketId: 'ticket' }))
}))
const confirm = vi.hoisted(() =>
  vi.fn(async () => {
    state.bundleEnabled = false
    return { response: 0 }
  })
)

vi.mock('electron', () => ({
  app: {
    getPath: () => process.env.KAIRO_DIAGNOSTICS_TEST_TMP ?? '/tmp/opencode',
    getVersion: () => '0.0.0-test'
  },
  dialog: { showMessageBox: confirm },
  ipcMain: {},
  shell: { openPath: vi.fn(async () => '') }
}))
vi.mock('../observability', () => ({
  collectDiagnosticBundle: vi.fn(async () => {
    state.nextBundle += 1
    const bundleSubmissionId = `bundle-${String(state.nextBundle).padStart(16, '0')}`
    return { bundleSubmissionId, payload: '{}\n', bytes: 3, spanCount: 0 }
  }),
  deleteDiagnosticBundle: vi.fn(),
  getDiagnosticsStatus: () => ({
    localFileEnabled: true,
    bundleEnabled: state.bundleEnabled,
    uploadEnabled: true,
    traceFilePath: '',
    traceFamilySize: 0
  }),
  uploadDiagnosticBundle: state.upload
}))
vi.mock('../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string) => fallback
}))
vi.mock('../observability/diagnostic-upload-endpoint', () => ({
  resolveDiagnosticOrcaChannel: () => 'dev',
  resolveDiagnosticTokenEndpoint: () => 'https://kairo.test/diagnostics/token'
}))

import { registerDiagnosticsHandlers } from './diagnostics'

function bundleIdFrom(preview: unknown): string {
  if (
    typeof preview === 'object' &&
    preview !== null &&
    'bundleSubmissionId' in preview &&
    typeof preview.bundleSubmissionId === 'string'
  ) {
    return preview.bundleSubmissionId
  }
  throw new Error('missing bundleSubmissionId')
}

describe('diagnostic upload consent', () => {
  afterEach(async () => {
    state.bundleEnabled = true
    state.nextBundle = 0
    state.upload.mockClear()
    confirm.mockClear()
    delete process.env.KAIRO_DIAGNOSTICS_TEST_TMP
  })

  it('rechecks consent before confirming and again after confirmation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kairo-diagnostics-ipc-'))
    process.env.KAIRO_DIAGNOSTICS_TEST_TMP = directory
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers ignore the IPC event; only the channel arguments drive behavior.
    const event = {} as IpcMainInvokeEvent
    const handlers = new Map<string, IpcHandleListener>()
    registerDiagnosticsHandlers({
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    })
    const collect = handlers.get('diagnostics:collectBundle')!
    const openPreview = handlers.get('diagnostics:openBundlePreview')!
    const upload = handlers.get('diagnostics:uploadBundle')!

    try {
      const first = bundleIdFrom(await collect(event, 30))
      await openPreview(event, first)
      state.bundleEnabled = false
      await expect(upload(event, first)).rejects.toThrow('sending diagnostics is disabled')
      expect(confirm).not.toHaveBeenCalled()

      state.bundleEnabled = true
      const second = bundleIdFrom(await collect(event, 30))
      await openPreview(event, second)
      await expect(upload(event, second)).rejects.toThrow('sending diagnostics is disabled')
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(state.upload).not.toHaveBeenCalled()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
