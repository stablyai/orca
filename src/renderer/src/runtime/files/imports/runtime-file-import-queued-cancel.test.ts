import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'

type PanelRender = () => ReactElement<{ sessionId: string; onCancel: (id: string) => void }>

const { panelRenders } = vi.hoisted(() => {
  const panelRenders: PanelRender[] = []
  return { panelRenders }
})
vi.mock('sonner', () => ({
  toast: {
    custom: vi.fn((render: PanelRender) => {
      panelRenders.push(render)
      return 'panel-toast'
    }),
    dismiss: vi.fn(),
    error: vi.fn()
  }
}))

import { toast } from 'sonner'
import { importExternalPathsToRuntime } from './runtime-file-import-client'
import {
  fsCancelRuntimeUpload,
  fsStageExternalPathsForRuntimeUpload,
  fsUploadExternalFileToRuntime,
  runtimeEnvironmentCall,
  installRuntimeFileClientEnvironment
} from '../runtime-file-client-test-harness'
import { createUploadProgressPanel } from '@/components/transfer-progress/upload-progress-panel'
import {
  getTransferSession,
  subscribeToTransferSessions,
  summarizeTransferSession
} from '@/components/transfer-progress/transfer-session-state'
import { reportEditorDropUploadRejections } from '@/components/editor/file-drop/editor-drop-upload-report'

installRuntimeFileClientEnvironment()

const BIG = 2_000_000_000

const stagedFile = (byteLength: number, inode: number): Record<string, unknown> => ({
  relativePath: '',
  kind: 'file',
  byteLength,
  inode,
  deviceId: 66,
  modifiedAtMs: 1_700_000_000_000
})

/** Big file uploading, small file queued behind it; resolves the big upload on demand. */
async function startTwoFileDrop(smallUploadError: string) {
  fsStageExternalPathsForRuntimeUpload.mockResolvedValue({
    sources: [
      {
        sourcePath: '/Users/me/big.iso',
        status: 'staged',
        name: 'big.iso',
        kind: 'file',
        entries: [stagedFile(BIG, 1)]
      },
      {
        sourcePath: '/Users/me/small.txt',
        status: 'staged',
        name: 'small.txt',
        kind: 'file',
        entries: [stagedFile(10, 2)]
      }
    ]
  })
  runtimeEnvironmentCall.mockImplementation(async (call: { method: string }) =>
    call.method === 'files.stat'
      ? { id: 'stat', ok: false, error: { code: 'not_found', message: 'not found' } }
      : { id: 'ok', ok: true, result: { ok: true }, _meta: { runtimeId: 'remote-runtime' } }
  )
  let finishBig!: () => void
  const bigDone = new Promise<{ byteLength: number }>((resolve) => {
    finishBig = () => resolve({ byteLength: BIG })
  })
  fsUploadExternalFileToRuntime.mockImplementation(async (req: { sourceRootPath: string }) => {
    if (req.sourceRootPath === '/Users/me/big.iso') {
      return bigDone
    }
    throw new Error(smallUploadError)
  })

  const panel = createUploadProgressPanel()
  const done = importExternalPathsToRuntime(
    {
      target: { kind: 'environment' as const, environmentId: 'env-1' },
      worktreeId: 'wt-1',
      worktreePath: '/remote/repo'
    },
    ['/Users/me/big.iso', '/Users/me/small.txt'],
    '/remote/repo/uploads',
    { progress: panel.progress }
  )
  await vi.waitFor(() => expect(fsUploadExternalFileToRuntime).toHaveBeenCalledTimes(1))
  const { props } = panelRenders.at(-1)!()
  const smallId = getTransferSession(props.sessionId)!.rows[1]!.transferId
  return { done, finishBig, sessionId: props.sessionId, smallId, cancel: props.onCancel }
}

function smallFileRequests(): number {
  const requests: { sourceRootPath: string }[] = fsUploadExternalFileToRuntime.mock.calls.flat()
  const uploads = requests.filter((req) => req.sourceRootPath === '/Users/me/small.txt').length
  const deconflicts = runtimeEnvironmentCall.mock.calls.filter(([call]) =>
    JSON.stringify(call).includes('small.txt')
  ).length
  return uploads + deconflicts
}

afterEach(() => {
  vi.useRealTimers()
})

describe('cancelling a dropped item that is still waiting its turn', () => {
  it('settles it as cancelled at once and never sends anything for it', async () => {
    const drop = await startTwoFileDrop('RuntimeUploadCancelledError: Upload cancelled')
    vi.useFakeTimers()
    const seen: string[] = []
    const unsubscribe = subscribeToTransferSessions(() => {
      const status = getTransferSession(drop.sessionId)?.rows[1]?.status
      if (status) {
        seen.push(status)
      }
    })

    drop.cancel(drop.smallId)
    const session = getTransferSession(drop.sessionId)!
    expect(session.rows[1]!.status).toBe('cancelled')
    expect(summarizeTransferSession(session)).toMatchObject({ activeCount: 1, totalBytes: BIG })

    await vi.advanceTimersByTimeAsync(15_000)
    vi.useRealTimers()
    drop.finishBig()
    const { results } = await drop.done
    unsubscribe()

    expect(seen).not.toContain('cancelling')
    expect(seen).not.toContain('unconfirmed')
    expect(smallFileRequests()).toBe(0)
    expect(fsCancelRuntimeUpload).not.toHaveBeenCalled()
    expect(results[1]).toMatchObject({ status: 'failed', cancelled: true })
  })

  it('does not report a cancelled item as failed when its file changed after staging', async () => {
    const drop = await startTwoFileDrop("File changed since it was staged: 'small.txt'")

    drop.cancel(drop.smallId)
    drop.finishBig()
    const { results } = await drop.done

    expect(getTransferSession(drop.sessionId)!.rows[1]!.status).toBe('cancelled')
    expect(results[1]).toMatchObject({ status: 'failed', cancelled: true })
    // The explorer drops cancelled results the same way before counting failures.
    expect(results.filter((r) => r.status === 'failed' && r.cancelled !== true)).toHaveLength(0)
    reportEditorDropUploadRejections(results)
    expect(toast.error).not.toHaveBeenCalled()
  })
})
