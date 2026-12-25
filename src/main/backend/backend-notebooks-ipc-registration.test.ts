import { MessageChannel, type MessagePort } from 'node:worker_threads'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslUncAccessGate from '../wsl/filesystem/wsl-unc-access-gate'

const { standInDir, standInScriptPath, stoppedDistros } = await vi.hoisted(async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir: getTmpdir } = await import('node:os')
  const { join: joinPath } = await import('node:path')
  const dir = mkdtempSync(joinPath(getTmpdir(), 'orca-standin-kernel-'))
  const scriptPath = joinPath(dir, 'standin-kernel.mjs')
  writeFileSync(
    scriptPath,
    [
      "import { createInterface } from 'node:readline'",
      "process.stdout.write(JSON.stringify({ type: 'ready' }) + '\\n')",
      'const rl = createInterface({ input: process.stdin })',
      "rl.on('line', (line) => {",
      '  const cmd = JSON.parse(line)',
      "  if (cmd.op !== 'execute') return",
      "  if (cmd.code === 'pid') {",
      "    process.stdout.write(JSON.stringify({ type: 'stream', content: { name: 'stdout', text: String(process.pid) } }) + '\\n')",
      "    process.stdout.write(JSON.stringify({ type: 'done', status: 'ok', execution_count: 1 }) + '\\n')",
      "  } else if (cmd.code === 'die') {",
      "    process.stderr.write('simulated crash\\n')",
      '    process.exit(1)',
      "  } else if (cmd.code.startsWith('burst:')) {",
      '    const count = Number(cmd.code.slice(6))',
      '    const out = []',
      '    for (let i = 0; i < count; i++) {',
      "      out.push(JSON.stringify({ type: 'stream', content: { name: 'stdout', text: 'line ' + i + '\\n' } }) + '\\n')",
      '    }',
      "    out.push(JSON.stringify({ type: 'done', status: 'ok', execution_count: 1 }) + '\\n')",
      "    process.stdout.write(out.join(''))",
      '  } else {',
      "    process.stdout.write(JSON.stringify({ type: 'stream', content: { name: 'stdout', text: cmd.code } }) + '\\n')",
      "    process.stdout.write(JSON.stringify({ type: 'done', status: 'ok', execution_count: 1 }) + '\\n')",
      '  }',
      '})',
      "rl.on('close', () => process.exit(0))"
    ].join('\n'),
    'utf8'
  )
  return { standInDir: dir, standInScriptPath: scriptPath, stoppedDistros: new Set<string>() }
})

const hitDistro = (target: string, distro?: string | null) => {
  const name = distro ?? /\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(target)?.[1]
  return name && stoppedDistros.has(name.toLowerCase()) ? name : null
}

vi.mock('electron', () => {
  throw new Error('Backend notebook handlers loaded Electron')
})
vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend notebook handlers loaded desktop window routing')
})
vi.mock('../../../resources/notebook/kernel-bridge.py?asset&asarUnpack', () => ({
  default: standInScriptPath
}))
vi.mock('../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: vi.fn(async () => false),
  confirmUnregisteredWslDistro: vi.fn(async () => false)
}))
vi.mock('../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslUncAccessGate>()
  return {
    ...actual,
    blockedWslDistroForPath: vi.fn(async (target: string, distro?: string | null) => {
      const hit = hitDistro(target, distro)
      return hit
        ? { distro: hit, state: 'stopped' as const }
        : actual.blockedWslDistroForPath(target, distro)
    }),
    assertWslBridgePathOnline: vi.fn((target: string) => {
      const hit = hitDistro(target)
      if (hit) {
        throw new actual.WslBridgeOfflineError(hit)
      }
      return actual.assertWslBridgePathOnline(target)
    }),
    assertWslUncPathRunning: vi.fn(async (target: string, distro?: string) => {
      const hit = hitDistro(target, distro)
      if (hit) {
        throw new actual.WslDistroStoppedError(hit)
      }
      return actual.assertWslUncPathRunning(target, distro)
    }),
    guardWslUncPathAccess: vi.fn(
      async <T>(
        target: string,
        fn: () => Promise<T>,
        opts?: { wake?: boolean; wslDistro?: string }
      ) => {
        const hit = opts?.wake === true ? null : hitDistro(target, opts?.wslDistro)
        if (hit) {
          throw new actual.WslDistroStoppedError(hit)
        }
        return actual.guardWslUncPathAccess(target, fn, opts)
      }
    )
  }
})

import * as env from '../../shared/app-lifecycle/app-environment'
import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  FILESYSTEM_DOWNLOAD_CHANNELS,
  MAIN_OWNED_FILESYSTEM_IPC_INVOKE_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import {
  BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  NOTEBOOK_IPC_CHANNELS
} from '../../shared/backend/backend-notebook-ipc-channels'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import type { KernelFrameEvent } from '../../shared/editor/notebooks/notebook-kernel-types'
import { setMainUiLanguage } from '../i18n/main-i18n'
import { resetSystemLanguageDetectionForTests } from '../i18n/system-language'
import { registerNotebookHandlersOn } from '../ipc/notebook-ipc-registration'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { installRealWorkerThreadChildProcesses } from '../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { createBackendCoreIpcHost, registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import { registerBackendNotebookIpcHandlers } from './backend-notebook-ipc-registration'
import { createDesktopBackendEnvironment } from './node-service-environment'

installRealWorkerThreadChildProcesses()

const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'
const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (m) => port.postMessage(m),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let activeClose: (() => Promise<void>) | null = null
const previousEnv = env.hasAppEnvironment() ? env.getAppEnvironment() : null

async function openBackend(
  prefix: string,
  opts?: { preferredSystemLanguages?: string[]; onHostSend?: (senderId: number | null) => void }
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
      isPackaged: false,
      preferredSystemLanguages: opts?.preferredSystemLanguages
    }).environment
  )

  const { port1, port2 } = new MessageChannel()
  const registered = new Set<string>()
  const framesBySender = new Map<number | null, KernelFrameEvent[]>()
  const isSend = (ch: string): ch is BackendCoreIpcHostSendChannel =>
    BACKEND_CORE_IPC_HOST_SEND_CHANNELS.some((x) => x === ch)
  let backendRpc!: BackendPortRpc
  const sig = () => new AbortController().signal
  let inFlightHostSends = 0
  let peakInFlightHostSends = 0

  const coreHost = createBackendCoreIpcHost({
    sendToRenderer: (senderId, channel, args) => {
      if (!isSend(channel)) {
        return undefined
      }
      inFlightHostSends += 1
      peakInFlightHostSends = Math.max(peakInFlightHostSends, inFlightHostSends)
      return backendRpc
        .call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, { op: 'send', senderId, channel, args }, sig())
        .then(() => {})
        .catch(() => {})
        .finally(() => {
          inFlightHostSends -= 1
        })
    }
  })
  const registrar = {
    ...coreHost.registrar,
    handle: (ch: string, fn: Parameters<typeof coreHost.registrar.handle>[1]) => (
      registered.add(ch),
      coreHost.registrar.handle(ch, fn)
    )
  }
  const disposeNotebooks = registerBackendNotebookIpcHandlers({ registrar, store })

  backendRpc = new BackendPortRpc(
    wrapPort(port2),
    'be-nb',
    async (method, params, s) => {
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return coreHost.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), s)
      }
      expect(method).toBe(BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD)
      const { senderId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
      if (senderId !== undefined) {
        coreHost.cleanupSender(senderId)
      }
      return null
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const mainRpc = new BackendPortRpc(
    wrapPort(port1),
    'main-nb',
    async (method, params) => {
      expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD)
      const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
      if (parsed.op === 'send' && parsed.channel === 'notebook:kernelFrame') {
        opts?.onHostSend?.(parsed.senderId)
        const list = framesBySender.get(parsed.senderId) ?? []
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notebook:kernelFrame payload is KernelFrameEvent.
        list.push(parsed.args[0] as KernelFrameEvent)
        framesBySender.set(parsed.senderId, list)
      }
      return null
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )

  const invoke = (channel: string, senderId: number, args: unknown[]) =>
    mainRpc.call(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, { channel, args, senderId }, sig())
  activeClose = async () => {
    await disposeNotebooks()
    coreHost.dispose()
    mainRpc.close()
    backendRpc.close()
    await closeTestStores()
    await fs.rm(dir, { recursive: true, force: true })
  }
  return {
    dir,
    repoDir,
    store,
    registered,
    framesBySender,
    invoke,
    disposeNotebooks,
    peakInFlightHostSends: () => peakInFlightHostSends,
    cleanupSender: (senderId: number) =>
      mainRpc.call(
        BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
        { connectionId: `desktop-renderer:${senderId}:1`, senderId },
        sig()
      )
  }
}

beforeEach(() => {
  stoppedDistros.clear()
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

afterAll(async () => {
  await fs.rm(standInDir, { recursive: true, force: true })
})

it('matches main channel inventory across fs, git, and notebook and preserves path, WSL, and i18n checks without Electron', async () => {
  const f = await openBackend('nb-inventory-', { preferredSystemLanguages: ['ja-JP'] })

  expect(NOTEBOOK_IPC_CHANNELS).toHaveLength(8)
  expect(f.registered).toEqual(new Set(NOTEBOOK_IPC_CHANNELS))
  for (const ch of NOTEBOOK_IPC_CHANNELS) {
    expect(BACKEND_CORE_IPC_INVOKE_CHANNELS).toContain(ch)
  }
  expect(BACKEND_CORE_IPC_HOST_SEND_CHANNELS).toContain('notebook:kernelFrame')
  expect(BACKEND_NOTEBOOK_HOST_SEND_CHANNELS).toEqual(['notebook:kernelFrame'])
  expect(MAIN_OWNED_FILESYSTEM_IPC_INVOKE_CHANNELS).toEqual(FILESYSTEM_DOWNLOAD_CHANNELS)
  for (const ch of FILESYSTEM_DOWNLOAD_CHANNELS) {
    expect(BACKEND_CORE_IPC_INVOKE_CHANNELS).not.toContain(ch)
  }

  // Verify every invoke and push channel declared in preload bridges is accounted for.
  const readBridge = (rel: string) => fs.readFile(join(process.cwd(), rel), 'utf8')
  const [fsBridge, gitBridge, nbBridge] = await Promise.all([
    readBridge('src/preload/api/filesystem/fs-bridge.ts'),
    readBridge('src/preload/api/source-control/git-bridge.ts'),
    readBridge('src/preload/api/document-preview/notebook-bridge.ts')
  ])
  const invokes = new Set<string>()
  const pushes = new Set<string>()
  for (const src of [fsBridge, gitBridge, nbBridge]) {
    for (const m of src.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)) {
      invokes.add(m[1]!)
    }
    for (const m of src.matchAll(/subscribeToIpc\(\s*'([^']+)'/g)) {
      pushes.add(m[1]!)
    }
  }
  const accountedInvokes = new Set<string>([
    ...BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
    ...MAIN_OWNED_FILESYSTEM_IPC_INVOKE_CHANNELS,
    ...NOTEBOOK_IPC_CHANNELS
  ])
  expect(accountedInvokes).toEqual(invokes)
  for (const push of pushes) {
    expect(BACKEND_CORE_IPC_HOST_SEND_CHANNELS).toContain(push)
  }

  // Exact path-refusal and stopped-WSL parity against direct registration.
  const directHost = createBackendCoreIpcHost()
  registerNotebookHandlersOn(f.store, directHost.registrar, (chs, load) =>
    registerLazyBackendIpcGroup(directHost.registrar, chs, load)
  )
  const directInvoke = (ch: (typeof NOTEBOOK_IPC_CHANNELS)[number], args: unknown[]) =>
    directHost.invoke({ channel: ch, args, senderId: 1 }, new AbortController().signal)
  const errMsg = (p: Promise<unknown>) => p.catch((e: Error) => e.message)

  const outsideDir = join(f.dir, 'outside')
  const validNb = join(f.repoDir, 'ok.ipynb')
  await fs.mkdir(outsideDir, { recursive: true })
  await fs.writeFile(validNb, '{}', 'utf8')
  await fs.symlink(outsideDir, join(f.repoDir, 'escape'), LINK_TYPE)

  for (const badRoot of [outsideDir, join(f.repoDir, 'escape')]) {
    const args = [{ filePath: validNb, rootPath: badRoot, python: process.execPath }]
    const [bErr, dErr] = await Promise.all([
      errMsg(f.invoke('notebook:createVenv', 11, args)),
      errMsg(directInvoke('notebook:createVenv', args))
    ])
    expect(bErr).toBe(dErr)
    expect(bErr).toContain('Access denied')
  }
  for (const badFile of [f.repoDir, '../relative.ipynb']) {
    const args = [{ filePath: badFile, python: process.execPath }]
    const [bErr, dErr] = await Promise.all([
      errMsg(f.invoke('notebook:startKernel', 11, args)),
      errMsg(directInvoke('notebook:startKernel', args))
    ])
    expect(bErr).toBe(dErr)
    expect(typeof bErr).toBe('string')
  }

  stoppedDistros.add('orca-nb-stopped')
  const wslRepo = '\\\\wsl.localhost\\orca-nb-stopped\\home\\dev\\repo'
  f.store.addRepo(makeRepo({ id: 'wsl-nb', path: wslRepo }))
  const wslArgs = [{ filePath: validNb, rootPath: wslRepo, python: process.execPath }]
  const [bWsl, dWsl] = await Promise.all([
    errMsg(f.invoke('notebook:createVenv', 11, wslArgs)),
    errMsg(directInvoke('notebook:createVenv', wslArgs))
  ])
  expect(bWsl).toBe(dWsl)
  expect(bWsl).toContain('WSL')

  // Localized error runs in backend without Electron (ja-JP from AppEnvironment).
  await setMainUiLanguage('system')
  const nb = join(f.repoDir, 'ja.ipynb')
  await fs.writeFile(nb, '{}', 'utf8')
  const res = await f.invoke('notebook:startKernel', 0, [
    { filePath: nb, python: process.execPath }
  ])
  expect(res).toMatchObject({ status: 'failed' })
  const detail =
    typeof res === 'object' && res !== null && 'detail' in res ? String(res.detail) : ''
  expect(detail.length).toBeGreaterThan(0)
  expect(detail).not.toContain('The notebook closed before its kernel started.')
  directHost.dispose()
})

it('ends kernels on window close, reload, kernel crash, and backend stop/quit without touching another window', async () => {
  const f = await openBackend('nb-lifecycle-')
  const nbPath = join(f.repoDir, 'work.ipynb')
  await fs.writeFile(nbPath, '{}', 'utf8')

  const startAndReadPid = async (senderId: number): Promise<number> => {
    const res = await f.invoke('notebook:startKernel', senderId, [
      { filePath: nbPath, python: process.execPath }
    ])
    expect(res).toEqual({ status: 'ready' })
    const before = f.framesBySender.get(senderId)?.length ?? 0
    await f.invoke('notebook:execute', senderId, [{ filePath: nbPath, code: 'pid' }])
    let pidText = ''
    await vi.waitFor(() => {
      const frames = (f.framesBySender.get(senderId) ?? []).slice(before)
      const stream = frames.find((e) => e.frame.type === 'stream')
      expect(stream).toBeDefined()
      pidText =
        stream && stream.frame.type === 'stream' ? String(stream.frame.content.text ?? '') : ''
    })
    return Number(pidText.trim())
  }

  // Two windows open the same notebook: each owns its own kernel process.
  const pidWin1 = await startAndReadPid(101)
  const pidWin2 = await startAndReadPid(102)
  expect(pidWin1).not.toBe(pidWin2)
  expect(isPidAlive(pidWin1)).toBe(true)
  expect(isPidAlive(pidWin2)).toBe(true)

  // Window 1 closes/reloads -> only Window 1's kernel dies; Window 2 keeps running.
  await f.cleanupSender(101)
  await vi.waitFor(() => expect(isPidAlive(pidWin1)).toBe(false))
  expect(isPidAlive(pidWin2)).toBe(true)

  // Window 1 starts a new kernel and it crashes -> exit frame goes only to Window 1.
  const pidCrash = await startAndReadPid(101)
  const win2Before = f.framesBySender.get(102)?.length ?? 0
  await f.invoke('notebook:execute', 101, [{ filePath: nbPath, code: 'die' }])
  await vi.waitFor(() => {
    expect(isPidAlive(pidCrash)).toBe(false)
    expect(
      (f.framesBySender.get(101) ?? []).some(
        (e) => e.frame.type === 'exit' && e.frame.detail.includes('simulated crash')
      )
    ).toBe(true)
  })
  expect(
    (f.framesBySender.get(102) ?? []).slice(win2Before).some((e) => e.frame.type === 'exit')
  ).toBe(false)
  expect(isPidAlive(pidWin2)).toBe(true)

  // Backend stop / Orca quit -> shuts down remaining Window 2 kernel and awaits exit.
  await f.disposeNotebooks()
  expect(isPidAlive(pidWin2)).toBe(false)
  await expect(
    f.invoke('notebook:startKernel', 102, [{ filePath: nbPath, python: process.execPath }])
  ).rejects.toThrow('not registered')
})

it('delivers 10,000 kernelFrame output lines serially in order only to the starting window without starving another window', async () => {
  const f = await openBackend('nb-burst-')
  const nbPath = join(f.repoDir, 'burst.ipynb')
  await fs.writeFile(nbPath, '{}', 'utf8')

  expect(
    await f.invoke('notebook:startKernel', 201, [{ filePath: nbPath, python: process.execPath }])
  ).toEqual({ status: 'ready' })
  expect(
    await f.invoke('notebook:startKernel', 202, [{ filePath: nbPath, python: process.execPath }])
  ).toEqual({ status: 'ready' })

  await f.invoke('notebook:execute', 201, [{ filePath: nbPath, code: 'burst:10000' }])
  await f.invoke('notebook:execute', 202, [{ filePath: nbPath, code: 'win2-ok' }])

  // Window 2 finishes while Window 1's 10,000-line burst is draining.
  await vi.waitFor(() => {
    const win2 = f.framesBySender.get(202) ?? []
    expect(win2.some((e) => e.frame.type === 'done')).toBe(true)
  })

  await vi.waitFor(
    () => {
      const win1 = f.framesBySender.get(201) ?? []
      expect(win1.some((e) => e.frame.type === 'done')).toBe(true)
    },
    { timeout: 20_000 }
  )

  const win1Frames = f.framesBySender.get(201) ?? []
  const win2Frames = f.framesBySender.get(202) ?? []
  expect(win1Frames).toHaveLength(10_001)
  expect(win1Frames[0]?.frame).toEqual({
    type: 'stream',
    content: { name: 'stdout', text: 'line 0\n' }
  })
  expect(win1Frames[9_999]?.frame).toEqual({
    type: 'stream',
    content: { name: 'stdout', text: 'line 9999\n' }
  })
  expect(win1Frames[10_000]?.frame).toEqual({ type: 'done', status: 'ok', execution_count: 1 })
  // Spot-check order across all 10,000 lines.
  for (let i = 0; i < 10_000; i++) {
    const frame = win1Frames[i]!.frame
    expect(frame.type === 'stream' ? frame.content.text : '').toBe(`line ${i}\n`)
  }
  expect(win2Frames).toEqual([
    { filePath: nbPath, frame: { type: 'stream', content: { name: 'stdout', text: 'win2-ok' } } },
    { filePath: nbPath, frame: { type: 'done', status: 'ok', execution_count: 1 } }
  ])
  expect(f.framesBySender.has(null)).toBe(false)
  // At most 1 in-flight kernelFrame RPC per active window (2 windows -> <= 2).
  expect(f.peakInFlightHostSends()).toBeLessThanOrEqual(2)
})
