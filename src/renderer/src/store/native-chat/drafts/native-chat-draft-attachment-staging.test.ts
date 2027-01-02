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
import { attachNativeChatLocalAttachmentPaths } from '@/components/native-chat/attachments/intake/native-chat-local-attachment-drop'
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

const upload = vi.fn<typeof window.api.fs.uploadPathsToAgentSessionAttachments>()

// The host restarted without re-pairing. Only the renderer still sees the old process as ready.
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeHostStatusEntry: () => ({
    snapshot: {
      verification: 'verified',
      transport: 'ready',
      pairingRevision: 1,
      status: { runtimeId: 'old', capabilities: ['agent-session.attachments.v1'] }
    }
  })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({
    runtimeId: 'current',
    capabilities: ['agent-session.attachments.v1']
  })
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
    upload.mockReset()
    vi.stubGlobal('window', {
      api: {
        fs: {
          uploadPathsToAgentSessionAttachments: upload,
          stat: vi.fn().mockResolvedValue({ isDirectory: false }),
          onAgentSessionAttachmentUploadProgress: () => () => {}
        }
      }
    })
  })

  afterEach(() => {
    releaseNativeChatStagedFiles(scope)
  })

  it.each(['Retry', 'send'])('rechecks the upload target on %s after handback', async (action) => {
    upload.mockImplementation(async (target) => {
      if (
        target.environmentId !== 'env-1' ||
        target.sessionId !== 'session-1' ||
        target.expectedEnvironmentPairingRevision !== 1
      ) {
        throw new Error('Wrong destination')
      }
      if (target.expectedEnvironmentRuntimeId !== 'current') {
        throw new Error(`Rejected runtime ${target.expectedEnvironmentRuntimeId}`)
      }
      return {
        uploaded: [
          { sourcePath: '/tmp/shot.png', path: '/host/agent-session-attachments/u2/shot.png' }
        ],
        skipped: [],
        failed: []
      }
    })
    stageNativeChatDraftFile(scope, '/tmp/shot.png')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/shot.png'])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/shot.png')).toMatchObject({
        status: 'failed',
        reason: 'Rejected runtime old'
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

    if (action === 'Retry') {
      retryNativeChatStagedUpload('/tmp/shot.png')
      await vi.waitFor(() =>
        expect(getNativeChatStagedUploadState('/tmp/shot.png')).toBeUndefined()
      )
    } else {
      const input = { text: '', attachments: [{ path: '/tmp/shot.png' }] }
      const retry = captureNativeChatStagedInput(scope, input)
      const sent = await retry.prepare(input, {
        sessionId: 'session-1',
        runtimeEnvironmentId: 'env-1'
      })
      retry.release()
      expect(sent.attachments).toEqual([{ path: '/host/agent-session-attachments/u2/shot.png' }])
    }
  })

  it('uploads a file whose reference had text typed against it or came back with undo', async () => {
    upload.mockImplementation(async ({ paths }) => ({
      uploaded: paths.map((sourcePath) => ({ sourcePath, path: `/host${sourcePath}` })),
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

  it('uploads a file attached together with a picture that follows it', async () => {
    upload.mockImplementation(async ({ paths }) => ({
      uploaded: paths.map((sourcePath) => ({ sourcePath, path: `/host${sourcePath}` })),
      skipped: [],
      failed: []
    }))
    const chat = 'agent-session:session-1'
    const image = { id: 'image-1', path: '/tmp/shot.png' }
    await attachNativeChatLocalAttachmentPaths({
      reserved: [
        { chipId: 'file-1', path: '/tmp/notes.txt' },
        { chipId: image.id, path: image.path }
      ],
      owner: OWNER,
      draftScopeKey: chat,
      chips: {
        begin: () => null,
        drop: () => true,
        // The editor writes the file's reference to the draft later than the picture.
        attachReferences: () => true,
        resolve: () => {
          updateNativeChatComposerDraft(chat, { images: [image] }, 'deferred')
          return true
        }
      },
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths: (_paths, _connectionId, options) => {
        options?.operation?.apply(() => {})
      },
      setNotice: vi.fn()
    })
    const input = { text: '@/tmp/notes.txt', attachments: [{ path: image.path }] }
    updateNativeChatComposerDraft(chat, { text: input.text }, 'deferred')
    const captured = captureNativeChatStagedInput(chat, input)
    const sent = await captured.prepare(input, {
      sessionId: 'session-1',
      runtimeEnvironmentId: 'env-1'
    })
    captured.release()
    expect(sent).toEqual({
      text: '@/host/tmp/notes.txt',
      attachments: [{ path: '/host/tmp/shot.png' }]
    })
    updateNativeChatComposerDraft(chat, { text: '', images: [] }, 'deferred')
  })

  it('stages restored files under the moved scope when the draft moves during restore resolution', async () => {
    const movedScope = 'draft:moved-session'
    const statGate = deferred<{ isDirectory: boolean; size: number }>()
    const origStat = window.api.fs.stat
    window.api.fs.stat = vi.fn().mockReturnValueOnce(statGate.promise)
    upload.mockImplementation(async ({ paths }) => ({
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
