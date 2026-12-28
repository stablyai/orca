import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureNativeChatStagedInput,
  isNativeChatStagedFileInScope,
  moveNativeChatStagedFiles,
  noteRestoredNativeChatDraft,
  reconcileNativeChatStagedDraft,
  releaseNativeChatStagedFiles,
  restoreUndoneNativeChatStagedFiles,
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from './native-chat-draft-attachment-staging'
import {
  addNativeChatPendingAttachment,
  settleNativeChatPendingAttachmentReferences
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import {
  getNativeChatStagedUploadState,
  retryNativeChatStagedUpload
} from './native-chat-staged-uploads'

const OWNER = {
  kind: 'runtime-session' as const,
  sessionId: 'session-1',
  environmentId: 'env-1',
  pairingRevision: 1
}

const TARGET = {
  environmentId: 'env-1',
  sessionId: 'session-1',
  expectedEnvironmentPairingRevision: 1,
  expectedEnvironmentRuntimeId: 'rt-1'
}

const uploadMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  upload: vi.fn(),
  abort: vi.fn()
}))

vi.mock('@/store/native-chat/attachments/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: uploadMocks.prepare,
  uploadNativeChatSessionAttachmentPaths: uploadMocks.upload,
  abortNativeChatSessionAttachmentUpload: uploadMocks.abort
}))

vi.mock('@/store/native-chat/attachments/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: () => OWNER
}))

const host = vi.hoisted((): { state: string; regained: Map<string, Set<() => void>> } => ({
  state: 'connected',
  regained: new Map()
}))

vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: () => host.state
}))

vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'Remote Mac'
}))

vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (environmentId: string, listener: () => void) => {
    const listeners = host.regained.get(environmentId) ?? new Set()
    host.regained.set(environmentId, listeners)
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('native-chat staged remote uploads', () => {
  const scope = 'structured:session-1'

  beforeEach(() => {
    host.state = 'connected'
    uploadMocks.prepare.mockReset().mockResolvedValue({ ok: true, target: TARGET })
    uploadMocks.upload.mockReset()
    uploadMocks.abort.mockReset()
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: vi.fn().mockResolvedValue({ isDirectory: false }),
          onAgentSessionAttachmentUploadProgress: () => () => {}
        }
      }
    })
  })

  afterEach(() => {
    releaseNativeChatStagedFiles(scope)
  })

  it('marks failure, supports Retry, and keeps staged files when a failed send returns to the draft', async () => {
    uploadMocks.upload.mockRejectedValueOnce(new Error('Link dropped')).mockResolvedValueOnce({
      uploaded: [
        { sourcePath: '/tmp/shot.png', path: '/host/agent-session-attachments/u2/shot.png' }
      ],
      skipped: [],
      failed: []
    })
    stageNativeChatDraftFile(scope, '/tmp/shot.png')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/shot.png'])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/shot.png')).toMatchObject({
        status: 'failed',
        reason: 'Link dropped'
      })
    )

    const captured = captureNativeChatStagedInput(scope, {
      text: '',
      attachments: [{ path: '/tmp/shot.png' }]
    })
    // Simulate handBack putting the image back in the draft before onSettled calls release().
    reconcileNativeChatStagedDraft(scope, {
      text: '',
      images: [{ id: 'i1', path: '/tmp/shot.png' }]
    })
    captured.release()
    expect(getNativeChatStagedUploadState('/tmp/shot.png')).toMatchObject({ status: 'failed' })

    retryNativeChatStagedUpload('/tmp/shot.png')
    await vi.waitFor(() => expect(getNativeChatStagedUploadState('/tmp/shot.png')).toBeUndefined())
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  it('uploads a file whose reference had text typed against it or came back with undo', async () => {
    uploadMocks.upload.mockImplementation(async ([sourcePath]: string[]) => ({
      uploaded: [{ sourcePath, path: `/host${sourcePath}` }],
      skipped: [],
      failed: []
    }))
    const path = '/tmp/a.txt'
    addNativeChatPendingAttachment(scope, { id: 'file-1', path: '', pending: true })
    settleNativeChatPendingAttachmentReferences(scope, [{ id: 'file-1', path }], undefined, true)
    stageNativeChatDraftFile(scope, path)
    const reference = readNativeChatComposerDraft(scope).text.trim()
    const write = (text: string): void => updateNativeChatComposerDraft(scope, { text }, 'deferred')
    const send = async (text: string): Promise<string> => {
      const captured = captureNativeChatStagedInput(scope, { text })
      const target = { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      const sent = await captured.prepare({ text }, target)
      captured.release()
      return sent.text
    }

    write(`${reference} and`)
    write(`${reference}and`)
    expect(await send(`${reference}and`)).toBe('@"/host/tmp/a.txt"and')
    write(`${reference} and`)
    expect(await send(`${reference} and`)).toBe('@/host/tmp/a.txt and')

    write('gone')
    expect(isNativeChatStagedFileInScope(scope, path)).toBe(false)
    restoreUndoneNativeChatStagedFiles(scope, { text: reference })
    write(reference)
    expect(await send(reference)).toBe('@/host/tmp/a.txt')

    // Only undo brings a removed file back: the same path typed again can be the host's own file.
    write('gone')
    write(reference)
    expect(isNativeChatStagedFileInScope(scope, path)).toBe(false)
    write('')
  })

  it('stages restored files under the moved scope when the draft moves during restore resolution', async () => {
    const movedScope = 'draft:moved-session'
    const statGate = deferred<{ isDirectory: boolean; size: number }>()
    const origStat = window.api.fs.stat
    window.api.fs.stat = vi.fn().mockReturnValueOnce(statGate.promise)
    uploadMocks.upload.mockImplementation(async (paths: string[]) => ({
      uploaded: paths.map((sourcePath) => ({
        sourcePath,
        path: `/host/agent-session-attachments/u/${sourcePath.split('/').pop()}`
      })),
      skipped: [],
      failed: []
    }))
    try {
      stageNativeChatDraftFile(scope, '/tmp/live.txt')
      noteRestoredNativeChatDraft(scope, {
        text: '',
        images: [{ id: 'restored-1', path: '/tmp/restored.png' }]
      })
      const captured = captureNativeChatStagedInput(scope, {
        text: '@/tmp/live.txt',
        attachments: [{ path: '/tmp/restored.png' }]
      })
      const preparePromise = captured.prepare(
        { text: '@/tmp/live.txt', attachments: [{ path: '/tmp/restored.png' }] },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      )
      moveNativeChatStagedFiles(scope, movedScope)
      statGate.resolve({ isDirectory: false, size: 128 })
      const result = await preparePromise
      expect(result.attachments).toEqual([
        { path: '/host/agent-session-attachments/u/restored.png' }
      ])
      expect(isNativeChatStagedFileInScope(movedScope, '/tmp/restored.png')).toBe(true)
      expect(isNativeChatStagedFileInScope(scope, '/tmp/restored.png')).toBe(false)
      captured.release()
      releaseNativeChatStagedFiles(movedScope)
    } finally {
      window.api.fs.stat = origStat
    }
  })
})
