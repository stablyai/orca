import { MessageChannel, type MessagePort } from 'node:worker_threads'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { relayedCalls, onRelayedAppend, attachmentStoreRef } = vi.hoisted(
  (): {
    relayedCalls: { method: string; params: unknown }[]
    onRelayedAppend: { fn: ((signal?: AbortSignal) => Promise<void> | void) | null }
    attachmentStoreRef: {
      current: { rootDir: string; storeFile: unknown; storeWith: unknown } | null
    }
  } => ({
    relayedCalls: [],
    onRelayedAppend: { fn: null },
    attachmentStoreRef: { current: null }
  })
)

vi.mock('electron', () => {
  throw new Error('Backend file write handlers loaded Electron')
})
vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend file write handlers loaded desktop window routing')
})
vi.mock('../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  disposeWatcherProcessAndWait: async () => {}
}))
vi.mock('../native-chat/agent-session-attachments/agent-session-attachment-store-registry', () => ({
  getAgentSessionAttachmentStore: () => attachmentStoreRef.current
}))
vi.mock('../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: async (
    _userDataPath: string,
    _selector: string,
    method: string,
    params: unknown,
    _timeoutMs?: number,
    _rev?: unknown,
    _rtId?: unknown,
    options?: { signal?: AbortSignal }
  ) => {
    options?.signal?.throwIfAborted()
    relayedCalls.push({ method, params })
    if (method === 'agentSessionAttachment.uploadStart') {
      return { id: 'u', ok: true, result: { uploadId: 'up-1' } }
    }
    if (method === 'agentSessionAttachment.uploadAppend') {
      await onRelayedAppend.fn?.(options?.signal)
      options?.signal?.throwIfAborted()
      return { id: 'u', ok: true, result: {} }
    }
    if (method === 'agentSessionAttachment.uploadCommit') {
      return {
        id: 'u',
        ok: true,
        result: { path: '/remote/attachments/a.txt', name: 'a.txt', byteLength: 5 }
      }
    }
    return { id: 'u', ok: true, result: {} }
  }
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => ({
    id,
    name: 'Remote',
    pairingRevision: 1,
    runtimeId: 'rt-1'
  })
}))

import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../shared/agent-session/agent-session-attachments'
import {
  BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  BACKEND_FILESYSTEM_WRITE_IPC_INVOKE_CHANNELS,
  FILESYSTEM_DROP_CHANNELS,
  FILESYSTEM_WRITE_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  isBackendRuntimeControlInvokeChannel
} from '../../shared/backend/backend-control-lane'
import {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  type BackendCoreIpcHostSendChannel,
  type BackendRuntimeCoreIpcHostParams
} from '../../shared/backend/backend-runtime-contract'
import { TRASH_DELETE_FAILED_MESSAGE } from '../../shared/file-access/trash-delete-failure'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import { setMainUiLanguage } from '../i18n/main-i18n'
import { resetSystemLanguageDetectionForTests } from '../i18n/system-language'
import * as localDiskReplace from '../filesystem/local-file-io/local-disk-bytes-replace'
import * as localRename from '../filesystem/destination-serialized-local-rename'
import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemWriteHandlersOn } from '../ipc/filesystem/mutations/filesystem-write-ipc-registration'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { createBackendCoreIpcHost, registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import { registerBackendDesktopStateIpcHandlers } from './backend-desktop-state-ipc-registration'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import { createDesktopBackendEnvironment } from './node-service-environment'

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)
const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'
const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (m) => port.postMessage(m),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

let activeClose: (() => Promise<void>) | null = null
const previousEnv = hasAppEnvironment() ? getAppEnvironment() : null

async function openBackend(
  prefix: string,
  opts?: {
    beforeEditorSave?: (path: string) => Promise<((saved: string) => void) | null>
    onHostAction?: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
    preferredSystemLanguages?: string[]
  }
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  const repoDir = join(dir, 'repo')
  const userDataDir = join(dir, 'userdata')
  const attachDir = join(dir, 'attachments')
  await Promise.all([
    mkdir(repoDir, { recursive: true }),
    mkdir(userDataDir, { recursive: true }),
    mkdir(attachDir, { recursive: true })
  ])
  testState.dir = dir
  const store = createStore()
  store.addRepo(makeRepo({ id: prefix, path: repoDir }))
  setAppEnvironment(
    createDesktopBackendEnvironment({
      protocol: 1,
      requiredCapabilities: ['runtime'],
      services: ['runtime'],
      build: '1.0.0',
      paths: { userData: userDataDir },
      appPath: dir,
      isPackaged: false,
      preferredSystemLanguages: opts?.preferredSystemLanguages
    }).environment
  )
  attachmentStoreRef.current = new AgentSessionAttachmentStore(attachDir, {
    hasSession: () => true
  })

  const { port1, port2 } = new MessageChannel()
  const hostActions: BackendRuntimeCoreIpcHostParams[] = []
  const registered = new Set<string>()
  const isSend = (ch: string): ch is BackendCoreIpcHostSendChannel =>
    BACKEND_CORE_IPC_HOST_SEND_CHANNELS.some((x) => x === ch)
  let backendRpc!: BackendPortRpc
  const callHost = (params: BackendRuntimeCoreIpcHostParams) =>
    backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params, new AbortController().signal)
  const coreHost = createBackendCoreIpcHost({
    sendToRenderer: (id, ch, args) => {
      if (isSend(ch)) {
        void callHost({ op: 'send', senderId: id, channel: ch, args }).catch(() => {})
      }
    }
  })
  const registrar = {
    ...coreHost.registrar,
    handle: (ch: string, fn: Parameters<typeof coreHost.registrar.handle>[1]) => {
      registered.add(ch)
      coreHost.registrar.handle(ch, fn)
    }
  }
  const disposeFs = registerBackendFilesystemIpcHandlers({
    registrar,
    store,
    callHost,
    runtime: {
      beforeEditorSave: opts?.beforeEditorSave,
      ensureStructuredAgentSessionHost: async () => {}
    }
  })
  backendRpc = new BackendPortRpc(wrapPort(port2), 'be-writes', async (method, params, sig) => {
    if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
      return coreHost.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), sig)
    }
    if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
      return coreHost.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), sig)
    }
    if (method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD) {
      const { senderId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
      if (senderId !== undefined) {
        coreHost.cleanupSender(senderId)
      }
      return null
    }
    throw new Error(`Unexpected: ${method}`)
  })
  const mainRpc = new BackendPortRpc(wrapPort(port1), 'main-writes', async (method, params) => {
    expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD)
    const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
    hostActions.push(parsed)
    return opts?.onHostAction ? opts.onHostAction(parsed) : null
  })
  const invoke = (
    channel: string,
    senderId: number,
    args: unknown[],
    senderWindow?: { kind: 'main'; windowKey: string }
  ) =>
    mainRpc.call(
      isBackendRuntimeControlInvokeChannel(channel)
        ? BACKEND_RUNTIME_CONTROL_INVOKE_METHOD
        : BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
      { channel, args, senderId, ...(senderWindow ? { senderWindow } : {}) },
      new AbortController().signal
    )
  activeClose = async () => {
    await disposeFs()
    coreHost.dispose()
    mainRpc.close()
    backendRpc.close()
    await closeTestStores()
    await rm(dir, { recursive: true, force: true })
  }
  return {
    dir,
    repoDir,
    userDataDir,
    store,
    registered,
    coreHost,
    hostActions,
    invoke,
    stopBackendPort: () => backendRpc.close(),
    cleanupSender: (senderId: number) =>
      mainRpc.call(
        BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
        { connectionId: `desktop-renderer:${senderId}:1`, senderId },
        new AbortController().signal
      ),
    hostPushes: () => hostActions.flatMap((a) => (a.op === 'send' ? [a] : []))
  }
}

beforeEach(() => {
  relayedCalls.length = 0
  onRelayedAppend.fn = null
  attachmentStoreRef.current = null
  resetSystemLanguageDetectionForTests()
})

afterEach(async () => {
  await activeClose?.()
  activeClose = null
  await setMainUiLanguage('en')
  resetSystemLanguageDetectionForTests()
  if (previousEnv) {
    setAppEnvironment(previousEnv)
  }
  vi.restoreAllMocks()
})

it('matches normal mode for writes, bot memory save, trash/idempotent trash, conflicts, and path/symlink refusals', async () => {
  const recorded: string[] = []
  let trashImpl: (path: string) => Promise<void> = async (target) => {
    await rm(target, { force: true })
  }
  const f = await openBackend('writes-parity-', {
    beforeEditorSave: async (p) => (p.endsWith('MEMORY.md') ? (s) => void recorded.push(s) : null),
    onHostAction: async (action) => {
      if (action.op === 'trash') {
        await trashImpl(action.path)
      }
      return null
    }
  })

  expect(BACKEND_FILESYSTEM_WRITE_IPC_INVOKE_CHANNELS).toEqual([
    ...FILESYSTEM_WRITE_CHANNELS,
    ...FILESYSTEM_DROP_CHANNELS
  ])
  expect(BACKEND_FILESYSTEM_WRITE_IPC_INVOKE_CHANNELS).toHaveLength(15)
  expect(f.registered).toEqual(new Set(BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS))
  expect(BACKEND_FILESYSTEM_HOST_SEND_CHANNELS).toContain('agentSessionAttachment:uploadProgress')
  expect(['fs:downloadFile', 'notebook:start'].some((ch) => f.registered.has(ch))).toBe(false)

  // Direct normal-mode registrar on the same store for exact error/result comparison.
  const directHost = createBackendCoreIpcHost()
  const directCtx = {
    ...createFilesystemHandlerContext(
      f.store,
      undefined,
      createSenderScopedRequestCancellations(),
      createSenderScopedRequestCancellations()
    ),
    trashItem: (p: string) => trashImpl(p)
  }
  registerFilesystemWriteHandlersOn(directCtx, directHost.registrar, (chs, load) =>
    registerLazyBackendIpcGroup(directHost.registrar, chs, load)
  )
  const directInvoke = (
    channel: (typeof BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)[number],
    args: unknown[]
  ) => directHost.invoke({ channel, args, senderId: 1 }, new AbortController().signal)

  const memFile = join(f.repoDir, 'MEMORY.md')
  const binFile = join(f.repoDir, 'data.bin')
  const outsideDir = join(f.dir, 'outside')
  await Promise.all([
    mkdir(outsideDir, { recursive: true }),
    writeFile(memFile, 'v0\n', 'utf8'),
    writeFile(join(outsideDir, 'secret.txt'), 'nope\n', 'utf8'),
    symlink(outsideDir, join(f.repoDir, 'escape'), LINK_TYPE)
  ])

  // Save + bot memory save + create + rename + copy + binary save.
  const v0Sig = getDiskBaselineSignature('v0\n')
  await expect(
    f.invoke('fs:writeFile', 11, [
      { filePath: memFile, content: 'v1\n', diskPrecondition: { expectedSignature: v0Sig } }
    ])
  ).resolves.toEqual({ ok: true })
  expect(recorded).toEqual(['v1\n'])
  await expect(
    f.invoke('fs:writeFileBytes', 11, [
      { filePath: binFile, bytes: new Uint8Array([1, 2, 3]), diskPrecondition: {} }
    ])
  ).resolves.toEqual({ ok: true })
  expect(Buffer.from(await readFile(binFile))).toEqual(Buffer.from([1, 2, 3]))

  const created = join(f.repoDir, 'sub', 'a.txt')
  const moved = join(f.repoDir, 'sub', 'b.txt')
  const copied = join(f.repoDir, 'sub', 'c.txt')
  await f.invoke('fs:createDir', 11, [{ dirPath: join(f.repoDir, 'sub') }])
  await f.invoke('fs:createFile', 11, [{ filePath: created }])
  await f.invoke('fs:rename', 11, [{ oldPath: created, newPath: moved }])
  await f.invoke('fs:copy', 11, [{ sourcePath: moved, destinationPath: copied }])
  expect(await readFile(copied, 'utf8')).toBe('')

  // Two windows saving the same file with the same baseline: exactly one wins, the other gets changed.
  const v1Sig = getDiskBaselineSignature('v1\n')
  const twoWins = await Promise.all([
    f.invoke('fs:writeFile', 11, [
      { filePath: memFile, content: 'win1\n', diskPrecondition: { expectedSignature: v1Sig } }
    ]),
    f.invoke('fs:writeFile', 12, [
      { filePath: memFile, content: 'win2\n', diskPrecondition: { expectedSignature: v1Sig } }
    ])
  ])
  expect(twoWins).toContainEqual({ ok: true })
  expect(twoWins).toContainEqual({ ok: false, diskConflict: 'changed' })

  // File changed on disk since opened matches normal mode identically.
  const staleArgs = [
    { filePath: memFile, content: 'late\n', diskPrecondition: { expectedSignature: v0Sig } }
  ]
  expect(await f.invoke('fs:writeFile', 11, staleArgs)).toEqual(
    await directInvoke('fs:writeFile', staleArgs)
  )

  // Trash goes through host op; repeat delete of already-missing file is idempotent even when host sets ENOENT via code.
  await f.invoke('fs:deletePath', 11, [{ targetPath: moved }])
  expect(f.hostActions).toContainEqual({ op: 'trash', path: moved })
  trashImpl = async () => {
    throw new Error('ENOENT: no such file or directory, trashItem')
  }
  await expect(f.invoke('fs:deletePath', 11, [{ targetPath: moved }])).resolves.toBeUndefined()

  // Trash unavailable matches normal mode word for word.
  trashImpl = async () => {
    throw new Error('Recycle Bin is disabled')
  }
  const errMsg = (p: Promise<unknown>) => p.catch((e: Error) => e.message)
  const [bTrashErr, dTrashErr] = await Promise.all([
    errMsg(f.invoke('fs:deletePath', 11, [{ targetPath: copied }])),
    errMsg(directInvoke('fs:deletePath', [{ targetPath: copied }]))
  ])
  expect(bTrashErr).toBe(dTrashErr)
  expect(bTrashErr).toBe(`${TRASH_DELETE_FAILED_MESSAGE}: Recycle Bin is disabled`)

  // Path outside allowed folders and escaping symlink match normal mode word for word.
  for (const bad of [join(outsideDir, 'secret.txt'), join(f.repoDir, 'escape', 'secret.txt')]) {
    const [bErr, dErr] = await Promise.all([
      errMsg(f.invoke('fs:writeFile', 11, [{ filePath: bad, content: 'x' }])),
      errMsg(directInvoke('fs:writeFile', [{ filePath: bad, content: 'x' }]))
    ])
    expect(bErr).toBe(dErr)
    expect(bErr).toContain('Access denied')
  }
  directHost.dispose()
})

it('runs a requested write once and fully even when its window closes right after', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const recorded: string[] = []
  const f = await openBackend('writes-close-', {
    beforeEditorSave: async () => {
      started.resolve()
      await release.promise
      return (saved) => void recorded.push(saved)
    }
  })
  const filePath = join(f.repoDir, 'notes.md')
  await writeFile(filePath, 'before\n', 'utf8')

  const pending = f.invoke('fs:writeFile', 21, [{ filePath, content: 'after-close\n' }])
  await started.promise
  await f.cleanupSender(21)
  release.resolve()

  await expect(pending).resolves.toEqual({ ok: true })
  expect(await readFile(filePath, 'utf8')).toBe('after-close\n')
  expect(recorded).toEqual(['after-close\n'])
})

it('leaves old or new content intact (never half), returns an error, and never retries when the backend stops mid-operation', async () => {
  const stopAndCheck = async (
    kind: 'save' | 'upload' | 'move' | 'delete',
    run: (
      f: Awaited<ReturnType<typeof openBackend>>,
      gate: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }
    ) => Promise<void>
  ) => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const f = await openBackend(`writes-stop-${kind}-`, {
      onHostAction: async (action) => {
        if (kind === 'delete' && action.op === 'trash') {
          started.resolve()
          await release.promise
        }
        return null
      }
    })
    try {
      await run(f, { started, release })
    } finally {
      release.resolve()
      await activeClose?.()
      activeClose = null
    }
  }

  // Mid-save (binary atomic replace paused before rename): target keeps complete old bytes.
  await stopAndCheck('save', async (f, { started, release }) => {
    const target = join(f.repoDir, 'doc.bin')
    await writeFile(target, Buffer.from('OLD-COMPLETE'))
    const realReplace = localDiskReplace.replaceLocalFileBytesIfUnchanged
    const spy = vi
      .spyOn(localDiskReplace, 'replaceLocalFileBytesIfUnchanged')
      .mockImplementationOnce(async (p, writeTemp, pre) =>
        realReplace(
          p,
          async (tmp, opts) => {
            await writeTemp(tmp, opts)
            started.resolve()
            await release.promise
          },
          pre
        )
      )
    const call = f.invoke('fs:writeFileBytes', 31, [
      { filePath: target, bytes: new Uint8Array([9, 9, 9]), diskPrecondition: {} }
    ])
    await started.promise
    f.stopBackendPort()
    await expect(call).rejects.toThrow(/disconnected/i)
    expect(await readFile(target, 'utf8')).toBe('OLD-COMPLETE')
    expect(spy).toHaveBeenCalledTimes(1)
  })

  // Mid-upload: commit never runs, caller sees disconnect error, no retry.
  await stopAndCheck('upload', async (f, { started, release }) => {
    const src = join(f.repoDir, 'upload.txt')
    await writeFile(src, 'hello', 'utf8')
    onRelayedAppend.fn = async () => {
      started.resolve()
      await release.promise
    }
    const call = f.invoke('fs:uploadPathsToAgentSessionAttachments', 32, [
      { environmentId: 'remote-1', sessionId: 's1', paths: [src], requestId: 'req-stop' }
    ])
    await started.promise
    f.stopBackendPort()
    await expect(call).rejects.toThrow(/disconnected/i)
    expect(relayedCalls.map((c) => c.method)).toEqual([
      'agentSessionAttachment.uploadStart',
      'agentSessionAttachment.uploadAppend'
    ])
  })

  // Mid-move: old file stays intact, destination absent, no retry.
  await stopAndCheck('move', async (f, { started, release }) => {
    const oldPath = join(f.repoDir, 'from.txt')
    const newPath = join(f.repoDir, 'to.txt')
    await writeFile(oldPath, 'whole-file', 'utf8')
    const spy = vi
      .spyOn(localRename, 'renameLocalPathSerializedByDestination')
      .mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
      })
    const call = f.invoke('fs:rename', 33, [{ oldPath, newPath }])
    await started.promise
    f.stopBackendPort()
    await expect(call).rejects.toThrow(/disconnected/i)
    expect(await readFile(oldPath, 'utf8')).toBe('whole-file')
    await expect(stat(newPath)).rejects.toThrow()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  // Mid-delete: backend stops while trash host action is in flight; caller sees error, no retry.
  await stopAndCheck('delete', async (f, { started }) => {
    const victim = join(f.repoDir, 'victim.txt')
    await writeFile(victim, 'keep-or-trash', 'utf8')
    const call = f.invoke('fs:deletePath', 34, [{ targetPath: victim }])
    await started.promise
    f.stopBackendPort()
    await expect(call).rejects.toThrow(/disconnected/i)
    expect(f.hostActions.filter((a) => a.op === 'trash')).toHaveLength(1)
    expect(await readFile(victim, 'utf8')).toBe('keep-or-trash')
  })
})

it('handles dropped paths, chat image intake authorization, and user upload cancel with progress push', async () => {
  const f = await openBackend('writes-drop-upload-')
  const goodPng = join(f.repoDir, 'pic.png')
  const outsideDir = join(f.dir, 'outside-drop')
  const outsidePng = join(outsideDir, 'secret.png')
  const uploadFile = join(f.repoDir, 'big.txt')
  await mkdir(outsideDir, { recursive: true })
  await Promise.all([
    writeFile(goodPng, ONE_BY_ONE_PNG),
    writeFile(outsidePng, ONE_BY_ONE_PNG),
    writeFile(uploadFile, 'payload', 'utf8')
  ])

  // Non-full-trust window is refused with the same error text as normal mode.
  await expect(
    f.invoke('fs:prepareDroppedPaths', 41, [{ paths: [goodPng], consumer: 'agent' }])
  ).rejects.toThrow('Dropped paths must come from a full app window')
  await expect(f.invoke('fs:storeLocalChatImage', 41, [goodPng, 5_000])).rejects.toThrow(
    'Chat images must come from a full app window'
  )

  const fullWindow = { kind: 'main' as const, windowKey: 'main' }
  await expect(
    f.invoke('fs:prepareDroppedPaths', 42, [{ paths: [goodPng], consumer: 'agent' }], fullWindow)
  ).resolves.toEqual({ paths: [goodPng], failures: [] })
  const stored = await f.invoke('fs:storeLocalChatImage', 42, [goodPng, 5_000], fullWindow)
  expect(stored).toMatchObject({ ok: true, path: expect.stringContaining('.png') })
  // Path authorization runs where the file is opened: relative outside-root chat image & outside-root import destination are refused.
  await expect(
    f.invoke(
      'fs:storeLocalChatImage',
      42,
      ['../../../../../../../outside-rel/pic.png', 5_000],
      fullWindow
    )
  ).resolves.toEqual({ ok: false, reason: 'permission-denied' })
  await expect(
    f.invoke('fs:importExternalPaths', 42, [{ sourcePaths: [outsidePng], destDir: f.repoDir }])
  ).resolves.toMatchObject({ results: [{ status: 'imported' }] })
  await expect(
    f.invoke('fs:importExternalPaths', 42, [{ sourcePaths: [goodPng], destDir: outsideDir }])
  ).rejects.toThrow('Access denied')

  // Upload progress goes only to the requesting sender; explicit user cancel aborts upload cleanly.
  const appendStarted = Promise.withResolvers<void>()
  onRelayedAppend.fn = (signal) => {
    appendStarted.resolve()
    return new Promise<void>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('Upload cancelled')), { once: true })
    })
  }
  const uploadPromise = f.invoke('fs:uploadPathsToAgentSessionAttachments', 43, [
    { environmentId: 'remote-1', sessionId: 's1', paths: [uploadFile], requestId: 'req-cancel' }
  ])
  await appendStarted.promise
  await vi.waitFor(() =>
    expect(
      f
        .hostPushes()
        .some((p) => p.channel === 'agentSessionAttachment:uploadProgress' && p.senderId === 43)
    ).toBe(true)
  )
  expect(
    f
      .hostPushes()
      .some((p) => p.channel === 'agentSessionAttachment:uploadProgress' && p.senderId !== 43)
  ).toBe(false)

  await f.invoke('fs:abortAgentSessionAttachmentUpload', 43, [{ requestId: 'req-cancel' }])
  await expect(uploadPromise).rejects.toThrow()
  expect(relayedCalls.at(-1)?.method).toBe('agentSessionAttachment.uploadAbort')
})

it('localizes backend upload errors from AppEnvironment preferred languages and settings.uiLanguage', async () => {
  const f = await openBackend('writes-i18n-', { preferredSystemLanguages: ['ja-JP'] })
  const oversized = join(f.repoDir, 'huge.bin')
  await writeFile(oversized, '')
  await truncate(oversized, AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1)

  const firstFailedReason = (result: unknown): string | undefined => {
    if (typeof result !== 'object' || result === null || !('failed' in result)) {
      return undefined
    }
    const failed = result.failed
    if (!Array.isArray(failed) || typeof failed[0] !== 'object' || failed[0] === null) {
      return undefined
    }
    return 'reason' in failed[0] && typeof failed[0].reason === 'string'
      ? failed[0].reason
      : undefined
  }

  // System language from bootstrap AppEnvironment -> Japanese error text.
  await setMainUiLanguage('system')
  const jaReason = firstFailedReason(
    await f.invoke('fs:uploadPathsToAgentSessionAttachments', 51, [
      { environmentId: 'remote-1', sessionId: 's1', paths: [oversized] }
    ])
  )
  expect(jaReason).toMatch(/MB/)
  expect(jaReason).not.toContain('limit of')

  // Switching settings.uiLanguage through backend settings:set updates backend error language.
  const disposeState = registerBackendDesktopStateIpcHandlers({
    registrar: f.coreHost.registrar,
    userDataPath: f.userDataDir,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settings:set only updates Store and i18n; runtime is unused.
    runtime: {} as never,
    store: f.store,
    hasLiveDesktopRenderer: () => false,
    hostSend: async () => {}
  })
  try {
    await f.invoke('settings:set', 51, [{ uiLanguage: 'es' }])
    const esReason = firstFailedReason(
      await f.invoke('fs:uploadPathsToAgentSessionAttachments', 51, [
        { environmentId: 'remote-1', sessionId: 's1', paths: [oversized] }
      ])
    )
    expect(esReason).toBeDefined()
    expect(esReason).not.toBe(jaReason)
    expect(esReason).not.toContain('exceeds the')
  } finally {
    disposeState()
  }
})
