import { MessageChannel, type MessagePort } from 'node:worker_threads'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { relayedCalls, onRelayedAppend, attachmentStoreRef } = vi.hoisted(
  (): {
    relayedCalls: { method: string; params: unknown }[]
    onRelayedAppend: { fn: ((signal?: AbortSignal) => Promise<void> | void) | null }
    attachmentStoreRef: { current: AgentSessionAttachmentStore | null }
  } => ({ relayedCalls: [], onRelayedAppend: { fn: null }, attachmentStoreRef: { current: null } })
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
    _u: string,
    _s: string,
    method: string,
    params: unknown,
    _t?: number,
    _r?: unknown,
    _id?: unknown,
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
    }
    return {
      id: 'u',
      ok: true,
      result:
        method === 'agentSessionAttachment.uploadCommit'
          ? { path: '/remote/attachments/a.txt', name: 'a.txt', byteLength: 5 }
          : {}
    }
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

import * as env from '../../shared/app-lifecycle/app-environment'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../shared/agent-session/agent-session-attachments'
import * as fsCh from '../../shared/backend/backend-filesystem-ipc-channels'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  isBackendRuntimeControlInvokeChannel
} from '../../shared/backend/backend-control-lane'
import * as rt from '../../shared/backend/backend-runtime-contract'
import { TRASH_DELETE_FAILED_MESSAGE } from '../../shared/file-access/trash-delete-failure'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import { setMainUiLanguage } from '../i18n/main-i18n'
import { resetSystemLanguageDetectionForTests } from '../i18n/system-language'
import * as localDiskReplace from '../filesystem/local-file-io/local-disk-bytes-replace'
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
const previousEnv = env.hasAppEnvironment() ? env.getAppEnvironment() : null

async function openBackend(
  prefix: string,
  opts?: {
    beforeEditorSave?: (path: string) => Promise<((saved: string) => void) | null>
    onHostAction?: (params: rt.BackendRuntimeCoreIpcHostParams) => Promise<unknown>
    preferredSystemLanguages?: string[]
  }
) {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), prefix)))
  const [repoDir, userDataDir, attachDir] = ['repo', 'userdata', 'attachments'].map((n) =>
    join(dir, n)
  )
  await Promise.all([repoDir, userDataDir, attachDir].map((d) => fs.mkdir(d, { recursive: true })))
  testState.dir = dir
  const store = createStore()
  store.addRepo(makeRepo({ id: prefix, path: repoDir }))
  env.setAppEnvironment(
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
  const hostActions: rt.BackendRuntimeCoreIpcHostParams[] = []
  const registered = new Set<string>()
  const isSend = (ch: string): ch is rt.BackendCoreIpcHostSendChannel =>
    rt.BACKEND_CORE_IPC_HOST_SEND_CHANNELS.some((x) => x === ch)
  let backendRpc!: BackendPortRpc
  const sig = () => new AbortController().signal
  const callHost = (params: rt.BackendRuntimeCoreIpcHostParams) =>
    backendRpc.call(rt.BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params, sig())
  const coreHost = createBackendCoreIpcHost({
    sendToRenderer: (id, ch, args) => {
      if (isSend(ch)) {
        void callHost({ op: 'send', senderId: id, channel: ch, args }).catch(() => {})
      }
    }
  })
  const registrar = {
    ...coreHost.registrar,
    handle: (ch: string, fn: Parameters<typeof coreHost.registrar.handle>[1]) => (
      registered.add(ch),
      coreHost.registrar.handle(ch, fn)
    )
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
  backendRpc = new BackendPortRpc(wrapPort(port2), 'be-writes', async (method, params, s) => {
    if (
      method === rt.BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD ||
      method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD
    ) {
      const schema =
        method === rt.BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD
          ? rt.BackendRuntimeCoreIpcInvokeParamsSchema
          : BackendRuntimeControlInvokeParamsSchema
      return coreHost.invoke(schema.parse(params), s)
    }
    expect(method).toBe(rt.BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD)
    const { senderId } = rt.BackendRuntimeCleanupConnectionParamsSchema.parse(params)
    if (senderId !== undefined) {
      coreHost.cleanupSender(senderId)
    }
    return null
  })
  const mainRpc = new BackendPortRpc(wrapPort(port1), 'main-writes', async (method, params) => {
    expect(method).toBe(rt.BACKEND_RUNTIME_CORE_IPC_HOST_METHOD)
    const parsed = rt.BackendRuntimeCoreIpcHostParamsSchema.parse(params)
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
        : rt.BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
      { channel, args, senderId, ...(senderWindow ? { senderWindow } : {}) },
      sig()
    )
  activeClose = async () => {
    await disposeFs()
    coreHost.dispose()
    mainRpc.close()
    backendRpc.close()
    await closeTestStores()
    await fs.rm(dir, { recursive: true, force: true })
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
        rt.BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
        { connectionId: `desktop-renderer:${senderId}:1`, senderId },
        sig()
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
    env.setAppEnvironment(previousEnv)
  }
  vi.restoreAllMocks()
})

it('matches normal mode for writes, bot memory save, trash/idempotent trash, conflicts, and path/symlink refusals', async () => {
  const recorded: string[] = []
  let trashImpl: (path: string) => Promise<void> = async (target) => {
    await fs.rm(target, { force: true })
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

  expect(fsCh.BACKEND_FILESYSTEM_WRITE_IPC_INVOKE_CHANNELS).toEqual([
    ...fsCh.FILESYSTEM_WRITE_CHANNELS,
    ...fsCh.FILESYSTEM_DROP_CHANNELS
  ])
  expect(fsCh.BACKEND_FILESYSTEM_WRITE_IPC_INVOKE_CHANNELS).toHaveLength(15)
  expect(f.registered).toEqual(new Set(fsCh.BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS))
  expect(fsCh.BACKEND_FILESYSTEM_HOST_SEND_CHANNELS).toContain(
    'agentSessionAttachment:uploadProgress'
  )
  expect(['fs:downloadFile', 'notebook:start'].some((ch) => f.registered.has(ch))).toBe(false)

  // Direct normal-mode registrar on the same store for exact error/result comparison.
  const directHost = createBackendCoreIpcHost()
  const cancels = createSenderScopedRequestCancellations
  registerFilesystemWriteHandlersOn(
    {
      ...createFilesystemHandlerContext(f.store, undefined, cancels(), cancels()),
      trashItem: (p) => trashImpl(p)
    },
    directHost.registrar,
    (chs, load) => registerLazyBackendIpcGroup(directHost.registrar, chs, load)
  )
  const directInvoke = (
    ch: (typeof fsCh.BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)[number],
    args: unknown[]
  ) => directHost.invoke({ channel: ch, args, senderId: 1 }, new AbortController().signal)

  const memFile = join(f.repoDir, 'MEMORY.md')
  const binFile = join(f.repoDir, 'data.bin')
  const outsideDir = join(f.dir, 'outside')
  await Promise.all([
    fs.mkdir(outsideDir, { recursive: true }),
    fs.writeFile(memFile, 'v0\n', 'utf8'),
    fs.writeFile(join(outsideDir, 'secret.txt'), 'nope\n', 'utf8'),
    fs.symlink(outsideDir, join(f.repoDir, 'escape'), LINK_TYPE)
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
  expect(Buffer.from(await fs.readFile(binFile))).toEqual(Buffer.from([1, 2, 3]))

  const created = join(f.repoDir, 'sub', 'a.txt')
  const moved = join(f.repoDir, 'sub', 'b.txt')
  const copied = join(f.repoDir, 'sub', 'c.txt')
  await f.invoke('fs:createDir', 11, [{ dirPath: join(f.repoDir, 'sub') }])
  await f.invoke('fs:createFile', 11, [{ filePath: created }])
  await f.invoke('fs:rename', 11, [{ oldPath: created, newPath: moved }])
  await f.invoke('fs:copy', 11, [{ sourcePath: moved, destinationPath: copied }])
  expect(await fs.readFile(copied, 'utf8')).toBe('')

  // Two windows saving the same file with the same baseline: exactly one wins, the other gets changed.
  const v1Sig = getDiskBaselineSignature('v1\n')
  const twoWins = await Promise.all(
    [11, 12].map((id, i) =>
      f.invoke('fs:writeFile', id, [
        {
          filePath: memFile,
          content: `win${i + 1}\n`,
          diskPrecondition: { expectedSignature: v1Sig }
        }
      ])
    )
  )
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

  // Trash unavailable, outside-root path, and escaping symlink match normal mode word for word.
  const errMsg = (p: Promise<unknown>) => p.catch((e: Error) => e.message)
  const pairErr = (
    ch: (typeof fsCh.BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)[number],
    args: unknown[]
  ) => Promise.all([errMsg(f.invoke(ch, 11, args)), errMsg(directInvoke(ch, args))])
  trashImpl = async () => {
    throw new Error('Recycle Bin is disabled')
  }
  const [bTrashErr, dTrashErr] = await pairErr('fs:deletePath', [{ targetPath: copied }])
  expect(bTrashErr).toBe(dTrashErr)
  expect(bTrashErr).toBe(`${TRASH_DELETE_FAILED_MESSAGE}: Recycle Bin is disabled`)

  for (const bad of [join(outsideDir, 'secret.txt'), join(f.repoDir, 'escape', 'secret.txt')]) {
    const [bErr, dErr] = await pairErr('fs:writeFile', [{ filePath: bad, content: 'x' }])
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
  await fs.writeFile(filePath, 'before\n', 'utf8')

  const pending = f.invoke('fs:writeFile', 21, [{ filePath, content: 'after-close\n' }])
  await started.promise
  await f.cleanupSender(21)
  release.resolve()

  await expect(pending).resolves.toEqual({ ok: true })
  expect(await fs.readFile(filePath, 'utf8')).toBe('after-close\n')
  expect(recorded).toEqual(['after-close\n'])
})

it('leaves old or new content intact (never half), returns an error, and never retries when the backend stops mid-operation', async () => {
  type Gate = { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }
  const stopAndCheck = async (
    kind: 'save' | 'upload' | 'delete',
    run: (f: Awaited<ReturnType<typeof openBackend>>, gate: Gate) => Promise<void>
  ) => {
    const gate: Gate = { started: Promise.withResolvers(), release: Promise.withResolvers() }
    const f = await openBackend(`writes-stop-${kind}-`, {
      onHostAction: async (a) => {
        if (kind === 'delete' && a.op === 'trash') {
          gate.started.resolve()
          await gate.release.promise
        }
        return null
      }
    })
    try {
      await run(f, gate)
    } finally {
      gate.release.resolve()
      await activeClose?.()
      activeClose = null
    }
  }

  await stopAndCheck('save', async (f, { started, release }) => {
    const target = join(f.repoDir, 'doc.bin')
    await fs.writeFile(target, Buffer.from('OLD-COMPLETE'))
    const realReplace = localDiskReplace.replaceLocalFileBytesIfUnchanged
    const spy = vi
      .spyOn(localDiskReplace, 'replaceLocalFileBytesIfUnchanged')
      .mockImplementationOnce((p, writeTemp, pre) =>
        realReplace(
          p,
          async (tmp, o) => (await writeTemp(tmp, o), started.resolve(), await release.promise),
          pre
        )
      )
    const call = f.invoke('fs:writeFileBytes', 31, [
      { filePath: target, bytes: new Uint8Array([9, 9, 9]), diskPrecondition: {} }
    ])
    await started.promise
    f.stopBackendPort()
    await expect(call).rejects.toThrow(/disconnected/i)
    expect(await fs.readFile(target, 'utf8')).toBe('OLD-COMPLETE')
    expect(spy).toHaveBeenCalledTimes(1)
  })

  await stopAndCheck('upload', async (f, { started, release }) => {
    const src = join(f.repoDir, 'upload.txt')
    await fs.writeFile(src, 'hello', 'utf8')
    onRelayedAppend.fn = async () => (started.resolve(), await release.promise)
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

  await stopAndCheck('delete', async (f, { started }) => {
    const victim = join(f.repoDir, 'victim.txt')
    await fs.writeFile(victim, 'keep-or-trash', 'utf8')
    const call = f.invoke('fs:deletePath', 34, [{ targetPath: victim }])
    await started.promise
    f.stopBackendPort()
    await expect(call).rejects.toThrow(/disconnected/i)
    expect(f.hostActions.filter((a) => a.op === 'trash')).toHaveLength(1)
    expect(await fs.readFile(victim, 'utf8')).toBe('keep-or-trash')
  })
})

it('handles dropped paths, chat image intake authorization, and user upload cancel with progress push', async () => {
  const f = await openBackend('writes-drop-upload-')
  const goodPng = join(f.repoDir, 'pic.png')
  const outsideDir = join(f.dir, 'outside-drop')
  const outsidePng = join(outsideDir, 'secret.png')
  const uploadFile = join(f.repoDir, 'big.txt')
  await fs.mkdir(outsideDir, { recursive: true })
  await Promise.all([
    fs.writeFile(goodPng, ONE_BY_ONE_PNG),
    fs.writeFile(outsidePng, ONE_BY_ONE_PNG),
    fs.writeFile(uploadFile, 'payload', 'utf8')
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
  const hasProgress = (pred: (id: number | null) => boolean) =>
    f
      .hostPushes()
      .some((p) => p.channel === 'agentSessionAttachment:uploadProgress' && pred(p.senderId))
  await vi.waitFor(() => expect(hasProgress((id) => id === 43)).toBe(true))
  expect(hasProgress((id) => id !== 43)).toBe(false)

  await f.invoke('fs:abortAgentSessionAttachmentUpload', 43, [{ requestId: 'req-cancel' }])
  await expect(uploadPromise).rejects.toThrow()
  expect(relayedCalls.at(-1)?.method).toBe('agentSessionAttachment.uploadAbort')
})

it('localizes backend upload errors from AppEnvironment preferred languages and settings.uiLanguage', async () => {
  const f = await openBackend('writes-i18n-', { preferredSystemLanguages: ['ja-JP'] })
  const oversized = join(f.repoDir, 'huge.bin')
  await fs.writeFile(oversized, '')
  await fs.truncate(oversized, AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1)

  const failReason = async (): Promise<string | undefined> => {
    const r = await f.invoke('fs:uploadPathsToAgentSessionAttachments', 51, [
      { environmentId: 'remote-1', sessionId: 's1', paths: [oversized] }
    ])
    const failed = typeof r === 'object' && r !== null && 'failed' in r ? r.failed : undefined
    const first = Array.isArray(failed) ? failed[0] : undefined
    return typeof first === 'object' &&
      first !== null &&
      'reason' in first &&
      typeof first.reason === 'string'
      ? first.reason
      : undefined
  }

  // System language from bootstrap AppEnvironment -> Japanese error text.
  await setMainUiLanguage('system')
  expect(await failReason()).toContain('チャット添付の上限')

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
    expect(await failReason()).toContain('supera el límite')
  } finally {
    disposeState()
  }
})
