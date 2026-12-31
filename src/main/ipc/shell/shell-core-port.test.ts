import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type * as Esbuild from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import type * as NodePath from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema
} from '#shared/backend/backend-control-lane'
import {
  BackendPortRpc,
  type BackendPort,
  type BackendPortRpcCallOptions
} from '#shared/backend/backend-port-rpc'
import { BACKEND_RUNTIME_RPC_LIMITS } from '#shared/backend/backend-runtime-contract'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import type {
  BackendDesktopCoreCallsDeps,
  registerBackendDesktopCoreCalls
} from '../../backend/backend-desktop-core-ipc-registration'
import type { resolveLocalFileRequestPath } from '../../filesystem/access/local-file-access-resolution'
import {
  clearApprovedUncHostsForTest,
  isApprovedUncHost
} from '../../filesystem/access/unc-host-approval'
import type { Store } from '../../persistence/loading-store/store'
import { registerBackendDesktopActions } from '../../startup/backend-desktop-actions'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { createBackendDesktopCoreCalls } from '../runtime-client/backend-core-calls'

// Use Windows path flavor on every host so UNC network share gates run deterministically.
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandleListener>(),
  showMessageBox: vi.fn<() => Promise<{ response: number }>>(),
  showOpenDialog:
    vi.fn<(...args: unknown[]) => Promise<{ canceled: boolean; filePaths: string[] }>>(),
  showItemInFolder: vi.fn<(filePath: string) => void>(),
  statWithoutArchiveLock: vi.fn<() => Promise<object>>()
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\Users\\me\\AppData\\Roaming\\Orca', on: vi.fn(), off: vi.fn() },
  BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
  clipboard: {},
  dialog: {
    showMessageBox: mocks.showMessageBox,
    showOpenDialog: mocks.showOpenDialog
  },
  ipcMain: {
    handle: (channel: string, listener: IpcHandleListener) => {
      mocks.handlers.set(channel, listener)
    },
    removeHandler: (channel: string) => {
      mocks.handlers.delete(channel)
    },
    on: vi.fn(),
    off: vi.fn()
  },
  Menu: {},
  nativeImage: {},
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  screen: { on: vi.fn(), off: vi.fn(), getAllDisplays: () => [] },
  shell: {
    showItemInFolder: mocks.showItemInFolder,
    openExternal: vi.fn(async () => {}),
    openPath: vi.fn(async () => '')
  },
  webContents: { fromId: () => null }
}))

vi.mock('../../filesystem/asar-transparent-fs', () => ({
  statWithoutArchiveLock: mocks.statWithoutArchiveLock
}))

const nodePort = (port: MessageChannel['port1']): BackendPort => ({
  postMessage: (message) => port.postMessage(message),
  onMessage: (listener) => (port.on('message', listener), () => port.off('message', listener)),
  onClose: (listener) => (port.on('close', listener), () => port.off('close', listener)),
  close: () => port.close()
})

type IsolatedBackendModule = {
  createBackendCoreIpcHost: typeof createBackendCoreIpcHost
  registerBackendDesktopCoreCalls: typeof registerBackendDesktopCoreCalls
  Store: typeof Store
  resolveLocalFileRequestPath: typeof resolveLocalFileRequestPath
  isApprovedUncHost: typeof isApprovedUncHost
}

const realPlatform = process.platform
const cleanups: (() => void)[] = []
let bundleDir = ''
let loadBackend: () => IsolatedBackendModule

// Bundles backend modules separately so main and every backend incarnation hold isolated session approval state.
async function buildIsolatedBackendBundle(hostPath: typeof NodePath): Promise<void> {
  bundleDir = mkdtempSync(hostPath.join(tmpdir(), 'orca-shell-backend-'))
  const outfile = hostPath.join(bundleDir, 'backend-bundle.cjs')
  const req = createRequire(hostPath.join(process.cwd(), 'package.json'))
  const esbuild: typeof Esbuild = req('esbuild')
  const options: Esbuild.BuildOptions = {
    stdin: {
      contents: [
        "export { createBackendCoreIpcHost } from './backend-core-ipc-host'",
        "export { registerBackendDesktopCoreCalls } from './backend-desktop-core-ipc-registration'",
        "export { Store } from '../persistence/loading-store/store'",
        "export { resolveLocalFileRequestPath } from '../filesystem/access/local-file-access-resolution'",
        "export { isApprovedUncHost } from '../filesystem/access/unc-host-approval'"
      ].join('\n'),
      resolveDir: hostPath.join(process.cwd(), 'src', 'main', 'backend'),
      loader: 'ts'
    },
    bundle: true,
    format: 'iife',
    globalName: 'backend',
    define: { 'import.meta.env.MODE': JSON.stringify(import.meta.env.MODE) },
    platform: 'node',
    outfile,
    logLevel: 'error',
    // Each backend gets fresh module state without sending the bundle through Vite again.
    banner: { js: 'module.exports = (require) => {' },
    footer: { js: 'return backend; }' },
    loader: { '.node': 'empty', '.png': 'empty', '.svg': 'text', '.md': 'text', '.sql': 'text' },
    plugins: [
      {
        name: 'win32-path-isolated',
        setup(build) {
          build.onResolve({ filter: /^(node:)?path$/ }, (args) =>
            args.namespace === 'winpath'
              ? { path: 'node:path', external: true }
              : { path: 'winpath', namespace: 'winpath' }
          )
          build.onLoad({ filter: /.*/, namespace: 'winpath' }, () => ({
            contents:
              "import p from 'node:path'; const w = p.win32; export default w; export const { join, resolve, dirname, basename, extname, isAbsolute, relative, normalize, sep, delimiter, parse, format, posix, win32, toNamespacedPath } = w;"
          }))
          build.onResolve({ filter: /^[^./#]/ }, (args) =>
            args.kind === 'entry-point' || args.path.startsWith('@orca/') || args.path === 'zod'
              ? undefined
              : { path: args.path, external: true }
          )
          build.onResolve({ filter: /\?/ }, (args) => ({ path: args.path, external: true }))
        }
      }
    ]
  }
  await esbuild.build(options).finally(esbuild.stop)
  const instantiate: (require: NodeJS.Require) => IsolatedBackendModule = req(outfile)
  loadBackend = () => instantiate(req)
}

type RunningBackend = {
  readonly calls: unknown[]
  readonly isApprovedUncHost: (host: string, persisted?: readonly string[]) => boolean
  readonly getAllowedUncHosts: () => readonly string[] | undefined
  readonly readUserFile: (filePath: string) => Promise<string>
  readonly client: BackendPortRpc
  readonly kill: () => void
}

function startBackend(serializedState: string): RunningBackend {
  const mod = loadBackend()
  const store = new mod.Store({ serializedState })
  const host = mod.createBackendCoreIpcHost()
  const deps: BackendDesktopCoreCallsDeps = {
    registrar: host.registrar,
    store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture never requests terminal restoration.
    runtime: {
      parts: { chatHost: { ensureStructuredAgentSessionHost: async () => undefined } }
    } as OrcaRuntimeService
  }
  const disposeCalls = mod.registerBackendDesktopCoreCalls(deps)
  const { port1, port2 } = new MessageChannel()
  const calls: unknown[] = []
  const server = new BackendPortRpc(
    nodePort(port2),
    'backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        const parsed = BackendRuntimeControlInvokeParamsSchema.parse(params)
        calls.push(parsed.args[0])
        return host.invoke(parsed, signal)
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const client = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    async () => null,
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const kill = () => {
    disposeCalls()
    host.dispose()
    client.close()
    server.close()
    port1.close()
    port2.close()
  }
  cleanups.push(kill)
  return {
    calls,
    isApprovedUncHost: mod.isApprovedUncHost,
    getAllowedUncHosts: () => store.getSettings().allowedUncHosts,
    readUserFile: (filePath) =>
      mod.resolveLocalFileRequestPath(filePath, { kind: 'user-file' }, store),
    client,
    kill
  }
}

function startMain(initialBackend: RunningBackend, settings: Partial<GlobalSettings> = {}) {
  mocks.handlers.clear()
  const ref = { current: initialBackend }
  const dispose = registerBackendDesktopActions(
    {
      readRuntimeControl: (method, params, signal) =>
        ref.current.client.call(method, params, signal),
      callRuntimeControl: (
        method: string,
        params: unknown,
        signal?: AbortSignal,
        callOptions?: BackendPortRpcCallOptions
      ) => ref.current.client.call(method, params, signal, callOptions)
    },
    {
      getSettings: () => Reflect.apply(Object.assign, null, [{}, settings])
    }
  )
  cleanups.push(dispose)
  const invoke = (channel: string, ...args: unknown[]): unknown => {
    const listener = mocks.handlers.get(channel)
    if (!listener) {
      throw new Error(`Missing handler for ${channel}`)
    }
    return Reflect.apply(listener, undefined, [
      { sender: { id: 1, isDestroyed: () => false } },
      ...args
    ])
  }
  return { ref, mainApproval: { isApprovedUncHost }, invoke }
}

beforeAll(async () => {
  const hostPath = await vi.importActual<typeof NodePath>('node:path')
  await buildIsolatedBackendBundle(hostPath)
})

afterAll(() => {
  if (bundleDir) {
    rmSync(bundleDir, { recursive: true, force: true })
  }
})

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  clearApprovedUncHostsForTest()
  mocks.statWithoutArchiveLock.mockResolvedValue({ isFile: () => true, isDirectory: () => false })
})

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
  clearApprovedUncHostsForTest()
  mocks.handlers.clear()
  Object.defineProperty(process, 'platform', { value: realPlatform })
  vi.clearAllMocks()
})

describe('shell backend desktop actions', () => {
  it('owns UNC approvals in the backend only across Open, Always allow, picker, and restart', async () => {
    const share = '\\\\fileserver.corp\\share\\notes.md'
    const alwaysShare = '\\\\other.corp\\share\\notes.md'
    const pickedShare = '\\\\picked.corp\\share\\shot.png'
    const backend = startBackend('{}')
    const main = startMain(backend)

    expect(main.mainApproval.isApprovedUncHost).not.toBe(backend.isApprovedUncHost)
    await expect(main.invoke('shell:pathExists', share)).resolves.toBe(false)
    expect(mocks.statWithoutArchiveLock).not.toHaveBeenCalled()

    // Open (allow-once): approved on backend only, never persisted, never stored in main.
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(main.invoke('shell:confirmUncHostAccess', 'fileserver.corp')).resolves.toBe(
      'allow-once'
    )
    expect(main.mainApproval.isApprovedUncHost('fileserver.corp')).toBe(false)
    expect(backend.isApprovedUncHost('fileserver.corp')).toBe(true)
    expect(backend.getAllowedUncHosts()).toBeUndefined()
    await expect(main.invoke('shell:pathExists', share)).resolves.toBe(true)
    await expect(backend.readUserFile(share)).resolves.toContain('fileserver.corp')

    // Always allow: persisted in backend store, never stored in main.
    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(main.invoke('shell:confirmUncHostAccess', 'other.corp')).resolves.toBe(
      'always-allow'
    )
    expect(main.mainApproval.isApprovedUncHost('other.corp')).toBe(false)
    expect(backend.getAllowedUncHosts()).toEqual(['other.corp'])
    await expect(main.invoke('shell:pathExists', alwaysShare)).resolves.toBe(true)

    // Picker on a UNC share: session-approved on backend only, not persisted.
    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [pickedShare] })
    await expect(main.invoke('shell:pickImage')).resolves.toBe(pickedShare)
    expect(main.mainApproval.isApprovedUncHost('picked.corp')).toBe(false)
    expect(backend.isApprovedUncHost('picked.corp')).toBe(true)
    expect(backend.getAllowedUncHosts()).toEqual(['other.corp'])
    await expect(backend.readUserFile(pickedShare)).resolves.toContain('picked.corp')

    // Backend restart drops allow-once, keeps persisted Always allow, and main agrees with backend.
    backend.kill()
    const restarted = startBackend(
      JSON.stringify({ settings: { allowedUncHosts: backend.getAllowedUncHosts() } })
    )
    main.ref.current = restarted
    await expect(main.invoke('shell:pathExists', share)).resolves.toBe(false)
    await expect(restarted.readUserFile(share)).rejects.toThrow('fileserver.corp')
    await expect(main.invoke('shell:pathExists', alwaysShare)).resolves.toBe(true)
    await expect(restarted.readUserFile(alwaysShare)).resolves.toContain('other.corp')
  })

  it('refuses approved and saved UNC shares when the backend dies', async () => {
    const share = '\\\\fileserver.corp\\share\\notes.md'
    const backend = startBackend(
      JSON.stringify({ settings: { allowedUncHosts: ['fileserver.corp'] } })
    )
    const main = startMain(backend, { allowedUncHosts: ['fileserver.corp'] })

    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(main.invoke('shell:confirmUncHostAccess', 'fileserver.corp')).resolves.toBe(
      'allow-once'
    )
    await expect(main.invoke('shell:pathExists', share)).resolves.toBe(true)

    backend.kill()
    mocks.statWithoutArchiveLock.mockClear()

    await expect(main.invoke('shell:pathExists', share)).resolves.toBe(false)
    await expect(main.invoke('shell:pathsExist', [share])).resolves.toEqual([false])
    await expect(main.invoke('shell:openInFileManager', share, 'local')).resolves.toEqual({
      ok: false,
      reason: 'not-found'
    })
    expect(mocks.statWithoutArchiveLock).not.toHaveBeenCalled()
    expect(mocks.showItemInFolder).not.toHaveBeenCalled()

    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(main.invoke('shell:confirmUncHostAccess', 'fileserver.corp')).resolves.toBe(
      'cancel'
    )
  })

  it('checks a whole pathsExist batch in one desktop:core call', async () => {
    const backend = startBackend('{}')
    const main = startMain(backend)

    for (const count of [10, 100]) {
      backend.calls.length = 0
      const batch = Array.from({ length: count }, (_, index) => `\\\\never.corp\\s\\${index}`)
      await expect(main.invoke('shell:pathsExist', batch)).resolves.toEqual(
        Array.from({ length: count }, () => false)
      )
      expect(backend.calls).toHaveLength(1)
    }
  })

  it('passes unknown SSH target fields through desktop:core unchanged', async () => {
    const target = {
      id: 'ssh-1',
      label: 'Dev',
      host: 'dev.internal',
      port: 22,
      username: 'alice',
      configHost: 'dev-box',
      source: 'future'
    }
    const backend = startBackend(JSON.stringify({ sshTargets: [target] }))
    const coreCalls = createBackendDesktopCoreCalls({
      readRuntimeControl: backend.client.call.bind(backend.client),
      callRuntimeControl: (method, params, signal, options) =>
        backend.client.call(method, params, signal, options)
    })

    await expect(coreCalls.getSshTarget('ssh-1')).resolves.toMatchObject({
      id: 'ssh-1',
      source: 'future'
    })
    await expect(coreCalls.getSshTarget('missing')).resolves.toBeNull()
  })

  it('expands Windows and POSIX home prefixes in shell:pickDirectory defaultPath', async () => {
    const backend = startBackend('{}')
    const main = startMain(backend)
    const home = homedir()
    const cases = [
      ['~\\.claude', `${home.replace(/\//g, '\\')}\\.claude`],
      ['~/.claude-personal', `${home.replace(/\//g, '\\')}\\.claude-personal`],
      ['~', home],
      ['~other\\.claude', '~other\\.claude']
    ] as const

    for (const [input, expected] of cases) {
      mocks.showOpenDialog.mockReset()
      mocks.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
      await expect(
        main.invoke('shell:pickDirectory', { defaultPath: input, showHiddenFiles: true })
      ).resolves.toBeNull()
      expect(mocks.showOpenDialog).toHaveBeenCalledWith({
        defaultPath: expected,
        properties: ['openDirectory', 'showHiddenFiles']
      })
    }
  })
})
