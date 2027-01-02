import { MessageChannel, type MessagePort } from 'node:worker_threads'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => {
  throw new Error('Backend file write handlers loaded Electron')
})
vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend file write handlers loaded desktop window routing')
})
vi.mock('../filesystem/watcher-process/parcel-watcher-process', () => ({
  disposeWatcherProcessAndWait: async () => {}
}))

import * as env from '#shared/app-lifecycle/app-environment'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  isBackendRuntimeControlInvokeChannel
} from '#shared/backend/backend-control-lane'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import * as rt from '#shared/backend/backend-runtime-contract'
import * as localDiskReplace from '../filesystem/local-file-io/local-disk-bytes-replace'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import { createDesktopBackendEnvironment } from './node-service-environment'

const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'
const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (m) => port.postMessage(m),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

let activeClose: (() => Promise<void>) | null = null
const closeActive = async (): Promise<void> => {
  const close = activeClose
  activeClose = null
  await close?.()
}
const previousEnv = env.hasAppEnvironment() ? env.getAppEnvironment() : null

async function openBackend(
  prefix: string,
  opts?: {
    beforeEditorSave?: (path: string) => Promise<((saved: string) => void) | null>
    onHostAction?: (params: rt.BackendRuntimeCoreIpcHostParams) => Promise<unknown>
  }
) {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), prefix)))
  const [repoDir, userDataDir] = ['repo', 'userdata'].map((n) => join(dir, n))
  await Promise.all([repoDir, userDataDir].map((d) => fs.mkdir(d, { recursive: true })))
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
      isPackaged: false
    }).environment
  )

  const { port1, port2 } = new MessageChannel()
  const hostActions: rt.BackendRuntimeCoreIpcHostParams[] = []
  let backendRpc!: BackendPortRpc
  const sig = () => new AbortController().signal
  const callHost = (params: rt.BackendRuntimeCoreIpcHostParams) =>
    backendRpc.call(rt.BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params, sig())
  const coreHost = createBackendCoreIpcHost()
  const disposeFs = registerBackendFilesystemIpcHandlers({
    registrar: coreHost.registrar,
    store,
    callHost,
    runtime: {
      parts: {
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        host: { accounts: { getCommitMessageAgentEnvironment: () => undefined } },
        workspaces: { beforeEditorSave: opts?.beforeEditorSave ?? (async () => null) }
      }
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
    const { senderId } = rt.BackendRuntimeCleanupConnectionParamsSchema.parse(params)
    if (senderId !== undefined) {
      coreHost.cleanupSender(senderId)
    }
    return null
  })
  const mainRpc = new BackendPortRpc(wrapPort(port1), 'main-writes', async (_method, params) => {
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
    hostActions,
    invoke,
    stopBackendPort: () => backendRpc.close(),
    cleanupSender: (senderId: number) =>
      mainRpc.call(
        rt.BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
        { connectionId: `desktop-renderer:${senderId}:1`, senderId },
        sig()
      )
  }
}

afterEach(async () => {
  await closeActive()
  if (previousEnv) {
    env.setAppEnvironment(previousEnv)
  }
  vi.restoreAllMocks()
})

it('finishes a save when its window closes right after and never reports success when the backend stops mid-write', async () => {
  // Window closes right after invoking fs:writeFile: save finishes fully on disk once.
  const saveStarted = Promise.withResolvers<void>()
  const saveRelease = Promise.withResolvers<void>()
  const recorded: string[] = []
  const closeBackend = await openBackend('writes-close-', {
    beforeEditorSave: async () => {
      saveStarted.resolve()
      await saveRelease.promise
      return (saved) => void recorded.push(saved)
    }
  })
  const notePath = join(closeBackend.repoDir, 'notes.md')
  await fs.writeFile(notePath, 'before\n', 'utf8')
  const pendingSave = closeBackend.invoke('fs:writeFile', 21, [
    { filePath: notePath, content: 'after-close\n' }
  ])
  await saveStarted.promise
  await closeBackend.cleanupSender(21)
  saveRelease.resolve()
  await expect(pendingSave).resolves.toEqual({ ok: true })
  expect(await fs.readFile(notePath, 'utf8')).toBe('after-close\n')
  expect(recorded).toEqual(['after-close\n'])
  await closeActive()

  // Backend port stops mid-save before atomic rename: rejects, keeps old bytes intact, never retries.
  const stopSaveGate = {
    started: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>()
  }
  const stopSave = await openBackend('writes-stop-save-')
  try {
    const target = join(stopSave.repoDir, 'doc.bin')
    await fs.writeFile(target, Buffer.from('OLD-COMPLETE'))
    const realReplace = localDiskReplace.replaceLocalFileBytesIfUnchanged
    const spy = vi
      .spyOn(localDiskReplace, 'replaceLocalFileBytesIfUnchanged')
      .mockImplementationOnce((p, writeTemp, pre) =>
        realReplace(
          p,
          async (tmp, o) => (
            await writeTemp(tmp, o),
            stopSaveGate.started.resolve(),
            await stopSaveGate.release.promise
          ),
          pre
        )
      )
    const call = stopSave.invoke('fs:writeFileBytes', 31, [
      { filePath: target, bytes: new Uint8Array([9, 9, 9]), diskPrecondition: {} }
    ])
    await stopSaveGate.started.promise
    stopSave.stopBackendPort()
    await expect(call).rejects.toThrow(/disconnected/i)
    expect(await fs.readFile(target, 'utf8')).toBe('OLD-COMPLETE')
    expect(spy).toHaveBeenCalledTimes(1)
  } finally {
    stopSaveGate.release.resolve()
    await closeActive()
  }

  // Backend port stops mid-trash: rejects, leaves file untouched, sends only one host trash op.
  const stopDeleteGate = {
    started: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>()
  }
  const stopDelete = await openBackend('writes-stop-delete-', {
    onHostAction: async (a) => {
      if (a.op === 'trash') {
        stopDeleteGate.started.resolve()
        await stopDeleteGate.release.promise
      }
      return null
    }
  })
  try {
    const victim = join(stopDelete.repoDir, 'victim.txt')
    await fs.writeFile(victim, 'keep-or-trash', 'utf8')
    const call = stopDelete.invoke('fs:deletePath', 34, [{ targetPath: victim }])
    await stopDeleteGate.started.promise
    stopDelete.stopBackendPort()
    await expect(call).rejects.toThrow(/disconnected/i)
    expect(stopDelete.hostActions.filter((a) => a.op === 'trash')).toHaveLength(1)
    expect(await fs.readFile(victim, 'utf8')).toBe('keep-or-trash')
  } finally {
    stopDeleteGate.release.resolve()
  }
})

it('refuses outside-root paths, escaping symlinks, and untrusted drops over real ports', async () => {
  const f = await openBackend('writes-boundaries-')
  const insideFile = join(f.repoDir, 'ok.txt')
  const outsideDir = join(f.dir, 'outside')
  const outsideFile = join(outsideDir, 'secret.txt')
  await fs.mkdir(outsideDir, { recursive: true })
  await Promise.all([
    fs.writeFile(insideFile, 'v0\n', 'utf8'),
    fs.writeFile(outsideFile, 'nope\n', 'utf8'),
    fs.symlink(outsideDir, join(f.repoDir, 'escape'), LINK_TYPE)
  ])

  await expect(
    f.invoke('fs:writeFile', 11, [{ filePath: insideFile, content: 'v1\n' }])
  ).resolves.toEqual({ ok: true })
  for (const bad of [outsideFile, join(f.repoDir, 'escape', 'secret.txt')]) {
    await expect(f.invoke('fs:writeFile', 11, [{ filePath: bad, content: 'x' }])).rejects.toThrow(
      'Access denied'
    )
  }
  expect(await fs.readFile(outsideFile, 'utf8')).toBe('nope\n')

  await expect(
    f.invoke('fs:importExternalPaths', 11, [{ sourcePaths: [insideFile], destDir: outsideDir }])
  ).rejects.toThrow('Access denied')

  await expect(
    f.invoke('fs:prepareDroppedPaths', 41, [{ paths: [insideFile], consumer: 'agent' }])
  ).rejects.toThrow('Dropped paths must come from a full app window')
  await expect(f.invoke('fs:storeLocalChatImage', 41, [insideFile, 5_000])).rejects.toThrow(
    'Chat images must come from a full app window'
  )

  const fullWindow = { kind: 'main' as const, windowKey: 'main' }
  await expect(
    f.invoke('fs:prepareDroppedPaths', 42, [{ paths: [insideFile], consumer: 'agent' }], fullWindow)
  ).resolves.toEqual({ paths: [insideFile], failures: [] })
  await expect(
    f.invoke(
      'fs:storeLocalChatImage',
      42,
      ['../../../../../../../outside-rel/pic.png', 5_000],
      fullWindow
    )
  ).resolves.toEqual({ ok: false, reason: 'permission-denied' })
})
