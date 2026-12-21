import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AMP_PLUGIN_FILE,
  AMP_PLUGIN_MARKER,
  getAmpPluginSource
} from '../../amp/agent-status-plugin-source'
import { AmpHookService } from '../../amp/hook-service'
import { writeOpenCodePluginConfig } from '../../opencode/status-hooks/opencode-plugin-config-writer'
import { ORCA_OPENCODE_PLUGIN_FILE } from '../../opencode/status-hooks/overlay-dir-names'
import {
  getOpenCode2PluginSource,
  getOpenCodeFamilyPluginSource,
  getOpenCodePluginSource
} from '../../opencode/status-hooks/plugin-source/status-plugin-module-source'
import {
  getPiAgentStatusExtensionSource,
  ORCA_PI_AGENT_STATUS_EXTENSION_FILE
} from '../../pi/managed-extensions/agent-status/agent-status-extension-source'
import {
  getPiPrefillExtensionSource,
  ORCA_PI_PREFILL_EXTENSION_FILE
} from '../../pi/managed-extensions/prefill-extension-source'
import {
  ORCA_MANAGED_EXTENSION_MARKER,
  PiTitlebarExtensionService
} from '../../pi/managed-extensions/titlebar-extension-service'
import {
  getPiTitlebarExtensionSource,
  ORCA_PI_EXTENSION_FILE
} from '../../pi/managed-extensions/titlebar-extension-source'
import {
  openCodeTuiPluginDirName,
  writeOpenCodeTuiPlugin
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { removePluginHookFiles } from './opencode-pi-plugin-hook-files'

const tempDirs: string[] = []
const REAL_HOME = realpathSync(homedir())

function createIsolatedDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  const resolved = realpathSync(dir)
  if (
    resolved === REAL_HOME ||
    resolved.startsWith(`${REAL_HOME}/`) ||
    resolved.startsWith(`${REAL_HOME}\\`)
  ) {
    throw new Error(`Refusing to use real home directory in test: ${resolved}`)
  }
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function transpileToCommonJs(source: string): string {
  const withoutImportMeta = source.replaceAll(
    'import.meta.url',
    JSON.stringify(pathToFileURL('/orca-sentinel/plugins/orca-opencode-status.js').href)
  )
  return ts.transpileModule(withoutImportMeta, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function requireCallable(value: unknown, label: string): (...args: unknown[]) => unknown {
  if (typeof value !== 'function') {
    throw new Error(`Expected ${label} to be a function`)
  }
  return (...args: unknown[]) => Reflect.apply(value, undefined, args)
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isObjectRecord(value)) {
    throw new Error(`Expected ${label} to be an object`)
  }
  return value
}

async function callAsyncRecord(
  fn: (...args: unknown[]) => unknown,
  ...args: unknown[]
): Promise<Record<string, unknown>> {
  return requireRecord(await fn(...args), 'async result')
}

async function callAsyncDisposer(
  fn: (...args: unknown[]) => unknown,
  ...args: unknown[]
): Promise<() => Promise<void>> {
  const disposer = requireCallable(await fn(...args), 'disposer')
  return async () => {
    await disposer()
  }
}

type SentinelRuntime = {
  exports: Record<string, unknown>
  globalObj: Record<string, unknown>
  env: Record<string, string | undefined>
  fsCalls: ReturnType<typeof vi.fn>
  fetchMock: ReturnType<typeof vi.fn>
  killMock: ReturnType<typeof vi.fn>
  setTimeoutMock: ReturnType<typeof vi.fn>
  setIntervalMock: ReturnType<typeof vi.fn>
}

function loadEmittedModule(
  source: string,
  options: {
    env: Record<string, string | undefined>
    argv?: string[]
    title?: string
    pid?: number
    platform?: NodeJS.Platform
    failIo?: boolean
    fetchImpl?: (...args: unknown[]) => Promise<unknown>
    fsImpl?: {
      statSync?: (path: string) => unknown
      readFileSync?: (path: string, encoding?: string) => string
      existsSync?: (path: string) => boolean
    }
  }
): SentinelRuntime {
  const failIo = options.failIo ?? true
  const fsCalls = vi.fn((op: string, path: string) => {
    if (failIo) {
      throw new Error(`unexpected ${op}(${path}) outside Orca`)
    }
  })
  const fsMock = {
    statSync: (path: string) => {
      fsCalls('statSync', path)
      return (
        options.fsImpl?.statSync?.(path) ?? { mtimeMs: 1, size: 1, ino: 1, isFile: () => false }
      )
    },
    readFileSync: (path: string, encoding?: string) => {
      fsCalls('readFileSync', path)
      return options.fsImpl?.readFileSync?.(path, encoding) ?? ''
    },
    existsSync: (path: string) => {
      fsCalls('existsSync', path)
      return options.fsImpl?.existsSync?.(path) ?? false
    }
  }
  const fetchMock = vi.fn(
    options.fetchImpl ??
      (async () => {
        if (failIo) {
          throw new Error('unexpected fetch outside Orca')
        }
        return { ok: true, headers: { get: () => null } }
      })
  )
  const killMock = vi.fn(() => {
    if (failIo) {
      throw new Error('unexpected process.kill outside Orca')
    }
  })
  const setTimeoutMock = vi.fn((...args: Parameters<typeof setTimeout>) => {
    if (failIo) {
      throw new Error('unexpected setTimeout outside Orca')
    }
    return setTimeout(...args)
  })
  const setIntervalMock = vi.fn((...args: Parameters<typeof setInterval>) => {
    if (failIo) {
      throw new Error('unexpected setInterval outside Orca')
    }
    return setInterval(...args)
  })
  const env: Record<string, string | undefined> = { ...options.env }
  const module: { exports: Record<string, unknown> } = { exports: {} }
  const requireMock = vi.fn((specifier: string) => {
    if (specifier === 'fs' || specifier === 'node:fs') {
      return fsMock
    }
    if (specifier === 'child_process') {
      return {
        spawn: () => {
          throw new Error('unexpected child_process.spawn')
        }
      }
    }
    throw new Error(`unexpected require(${specifier})`)
  })
  const context: Record<string, unknown> = {
    module,
    exports: module.exports,
    require: requireMock,
    process: {
      env,
      argv: options.argv ?? ['node', '/usr/bin/agent'],
      title: options.title ?? 'node',
      pid: options.pid ?? 5150,
      platform: options.platform ?? 'linux',
      cwd: () => '/tmp/worktree',
      kill: killMock
    },
    fetch: fetchMock,
    console: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
    Promise,
    Buffer,
    URL,
    AbortController,
    Date,
    setTimeout: setTimeoutMock,
    clearTimeout,
    setInterval: setIntervalMock,
    clearInterval
  }
  context.globalThis = context
  createContext(context)
  runInContext(transpileToCommonJs(source), context)
  return {
    exports: module.exports,
    globalObj: context,
    env,
    fsCalls,
    fetchMock,
    killMock,
    setTimeoutMock,
    setIntervalMock
  }
}

const ENDPOINT_ONLY_ENV = {
  ORCA_AGENT_HOOK_ENDPOINT: '/nonexistent/sentinel/endpoint.env',
  ORCA_AGENT_HOOK_PORT: '4321',
  ORCA_AGENT_HOOK_TOKEN: 'secret-token'
}

const MANAGED_DATA = '/orca/managed/opencode/acct/data'
const MANAGED_STATE = '/orca/managed/opencode/acct/state'

function managedXdgEnv(
  extra: Record<string, string | undefined> = {}
): Record<string, string | undefined> {
  return {
    HOME: '/home/dev',
    XDG_DATA_HOME: MANAGED_DATA,
    XDG_STATE_HOME: MANAGED_STATE,
    ORCA_DATA_ACCOUNT_DATA_HOME: MANAGED_DATA,
    ORCA_DATA_ACCOUNT_STATE_HOME: MANAGED_STATE,
    ORCA_DATA_ACCOUNT_ORIGINAL_ENV: JSON.stringify({
      XDG_DATA_HOME: '/host/share',
      XDG_STATE_HOME: null
    }),
    ...extra
  }
}

describe('Amp plugin outside Orca', () => {
  it.each([undefined, ''])(
    'registers zero handlers and never allows tool.call when ORCA_PANE_KEY is %j',
    (paneKey) => {
      const runtime = loadEmittedModule(getAmpPluginSource(), {
        env: { ...ENDPOINT_ONLY_ENV, ...(paneKey !== undefined ? { ORCA_PANE_KEY: paneKey } : {}) }
      })
      const on = vi.fn()
      const factory = requireCallable(runtime.exports.default, 'amp default export')

      expect(factory({ on })).toBeUndefined()
      expect(on).not.toHaveBeenCalled()
      expect(runtime.fsCalls).not.toHaveBeenCalled()
      expect(runtime.fetchMock).not.toHaveBeenCalled()
      expect(runtime.setTimeoutMock).not.toHaveBeenCalled()
    }
  )

  it('preserves tool.call allow and status posting when ORCA_PANE_KEY is present', async () => {
    const runtime = loadEmittedModule(getAmpPluginSource(), {
      env: { ORCA_PANE_KEY: 'pane-1', ORCA_AGENT_HOOK_PORT: '4321', ORCA_AGENT_HOOK_TOKEN: 'tok' },
      failIo: false
    })
    const handlers: Record<string, (event: unknown) => unknown> = {}
    const factory = requireCallable(runtime.exports.default, 'amp default export')
    factory({
      on: (name: string, fn: (event: unknown) => unknown) => {
        handlers[name] = fn
      }
    })

    expect(Object.keys(handlers)).toEqual([
      'session.start',
      'agent.start',
      'tool.call',
      'tool.result',
      'agent.end'
    ])
    expect(
      handlers['tool.call']({ thread: { id: 't1' }, toolUseID: 'u1', tool: 'bash', input: {} })
    ).toEqual({ action: 'allow' })
    await vi.waitFor(() => expect(runtime.fetchMock).toHaveBeenCalledTimes(1))
  })
})

describe('Pi / OMP / Prime Agent extensions outside Orca', () => {
  it.each(['pi', 'omp', 'prime-agent'] as const)(
    '%s agent-status is inert at import and registers nothing without ORCA_PANE_KEY',
    (kind) => {
      for (const paneKey of [undefined, '']) {
        const runtime = loadEmittedModule(getPiAgentStatusExtensionSource(kind), {
          env: {
            ...ENDPOINT_ONLY_ENV,
            PRIME_AGENT_INTERNAL_DAEMON_WORKER: '1',
            ORCA_PI_STATUS_OWNED: '9999',
            ORCA_PRIME_AGENT_STATUS_OWNED: '9999',
            ORCA_OMP_PREFILL: 'draft prompt',
            ...(paneKey !== undefined ? { ORCA_PANE_KEY: paneKey } : {})
          }
        })
        expect(runtime.globalObj.__orcaPiStatusPostQueue).toBeUndefined()
        expect(runtime.setTimeoutMock).not.toHaveBeenCalled()

        const on = vi.fn()
        const registerCommand = vi.fn()
        const eventsOn = vi.fn()
        const factory = requireCallable(runtime.exports.default, `${kind} default export`)
        factory({ on, registerCommand, setModel: vi.fn(), events: { on: eventsOn } })

        expect(on).not.toHaveBeenCalled()
        expect(registerCommand).not.toHaveBeenCalled()
        expect(eventsOn).not.toHaveBeenCalled()
        expect(runtime.killMock).not.toHaveBeenCalled()
        expect(runtime.env.ORCA_PI_STATUS_OWNED).toBe('9999')
        expect(runtime.env.ORCA_PRIME_AGENT_STATUS_OWNED).toBe('9999')
        expect(runtime.globalObj.__orcaPiStatusPostQueue).toBeUndefined()
        expect(runtime.fsCalls).not.toHaveBeenCalled()
        expect(runtime.fetchMock).not.toHaveBeenCalled()
        expect(runtime.setTimeoutMock).not.toHaveBeenCalled()
      }
    }
  )

  it('keeps Pi native-chat child roster publish under ORCA_STRUCTURED_SESSION with zero hook I/O', async () => {
    const runtime = loadEmittedModule(getPiAgentStatusExtensionSource('pi'), {
      env: { ...ENDPOINT_ONLY_ENV, ORCA_STRUCTURED_SESSION: '1' }
    })
    const handlers: Record<string, ((event?: unknown, ctx?: unknown) => void)[]> = {}
    const busHandlers: Record<string, ((event: unknown) => void)[]> = {}
    const factory = requireCallable(runtime.exports.default, 'pi default export')
    factory({
      on: (name: string, fn: (event?: unknown, ctx?: unknown) => void) => {
        ;(handlers[name] ??= []).push(fn)
      },
      events: {
        on: (name: string, fn: (event: unknown) => void) => {
          ;(busHandlers[name] ??= []).push(fn)
        }
      }
    })

    const setStatus = vi.fn()
    for (const fn of handlers.session_start ?? []) {
      fn({}, { hasUI: true, ui: { setStatus } })
    }
    for (const fn of busHandlers['subagent:async-started'] ?? []) {
      fn({ runId: 'sub-1', agent: 'worker', description: 'inspect' })
    }
    await Promise.resolve()

    expect(setStatus).toHaveBeenCalledWith(
      'orca-subagents',
      expect.stringContaining('"id":"sub-1"')
    )
    expect(runtime.fsCalls).not.toHaveBeenCalled()
    expect(runtime.fetchMock).not.toHaveBeenCalled()
    expect(runtime.setTimeoutMock).not.toHaveBeenCalled()
  })

  it('does not admit bare-shell OMP under ORCA_STRUCTURED_SESSION without ORCA_PANE_KEY', () => {
    const runtime = loadEmittedModule(getPiAgentStatusExtensionSource('pi'), {
      env: { ...ENDPOINT_ONLY_ENV, ORCA_STRUCTURED_SESSION: '1' },
      argv: ['node', '/usr/local/bin/omp']
    })
    const on = vi.fn()
    const factory = requireCallable(runtime.exports.default, 'pi default export')
    factory({ on, events: { on: vi.fn() } })

    expect(on).not.toHaveBeenCalled()
    expect(runtime.fsCalls).not.toHaveBeenCalled()
  })

  it.each(['pi', 'omp'] as const)(
    '%s prefill and titlebar register nothing without ORCA_PANE_KEY',
    (kind) => {
      for (const source of [
        getPiPrefillExtensionSource(kind),
        getPiTitlebarExtensionSource(kind)
      ]) {
        const runtime = loadEmittedModule(source, {
          env: {
            ORCA_PI_PREFILL: 'hello',
            ORCA_OMP_PREFILL: 'hello',
            ORCA_PI_TITLE_MARKER_OWNED: '9999'
          }
        })
        const on = vi.fn()
        const factory = requireCallable(runtime.exports.default, `${kind} extension export`)
        factory({ on, getSessionName: () => 's1' })

        expect(on).not.toHaveBeenCalled()
        expect(runtime.env.ORCA_PI_PREFILL).toBe('hello')
        expect(runtime.env.ORCA_OMP_PREFILL).toBe('hello')
        expect(runtime.env.ORCA_PI_TITLE_MARKER_OWNED).toBe('9999')
        expect(runtime.setIntervalMock).not.toHaveBeenCalled()
        expect(runtime.setTimeoutMock).not.toHaveBeenCalled()
      }
    }
  )

  it('preserves Prime Agent daemon-only admission and Pi prefill with ORCA_PANE_KEY', () => {
    const frontend = loadEmittedModule(getPiAgentStatusExtensionSource('prime-agent'), {
      env: { ORCA_PANE_KEY: 'pane-1' },
      failIo: false
    })
    const frontendOn = vi.fn()
    requireCallable(
      frontend.exports.default,
      'prime frontend export'
    )({
      on: frontendOn,
      events: { on: vi.fn() }
    })
    expect(frontendOn).not.toHaveBeenCalled()

    const daemon = loadEmittedModule(getPiAgentStatusExtensionSource('prime-agent'), {
      env: { ORCA_PANE_KEY: 'pane-1', PRIME_AGENT_INTERNAL_DAEMON_WORKER: '1' },
      failIo: false
    })
    const daemonOn = vi.fn()
    requireCallable(
      daemon.exports.default,
      'prime daemon export'
    )({
      on: daemonOn,
      events: { on: vi.fn() }
    })
    expect(daemonOn).toHaveBeenCalled()

    const prefill = loadEmittedModule(getPiPrefillExtensionSource('pi'), {
      env: { ORCA_PANE_KEY: 'pane-1', ORCA_PI_PREFILL: 'hello' },
      failIo: false
    })
    const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<void>> = {}
    requireCallable(
      prefill.exports.default,
      'pi prefill export'
    )({
      on: (name: string, fn: (event: unknown, ctx: unknown) => Promise<void>) => {
        handlers[name] = fn
      }
    })
    const setEditorText = vi.fn()
    void handlers.session_start({ reason: 'startup' }, { hasUI: true, ui: { setEditorText } })
    expect(setEditorText).toHaveBeenCalledWith('hello')
  })
})

describe('OpenCode / OpenCode 2 / MiMo plugins outside Orca', () => {
  it.each([
    ['opencode', getOpenCodePluginSource()],
    ['opencode2', getOpenCode2PluginSource()],
    ['mimo', getOpenCodeFamilyPluginSource('/hook/mimo-code', { emitSessionStart: false })]
  ])(
    '%s v1 and v2 entrypoints register nothing without ORCA_PANE_KEY or managed XDG',
    async (_name, source) => {
      for (const apiMode of ['v1', 'v2'] as const) {
        const runtime = loadEmittedModule(source, {
          env: {
            ...ENDPOINT_ONLY_ENV,
            ...(apiMode === 'v1' ? { ORCA_OPENCODE_PLUGIN_API: 'v1' } : {})
          },
          argv: ['opencode', 'serve']
        })

        if (apiMode === 'v1') {
          const factory = requireCallable(runtime.exports.default, 'opencode v1 export')
          expect(await callAsyncRecord(factory, {})).toEqual({})
        } else {
          const plugin = requireRecord(runtime.exports.default, 'opencode v2 export')
          const server = requireCallable(plugin.server, 'opencode server')
          expect(await callAsyncRecord(server, {})).toEqual({})
          if (plugin.setup !== undefined) {
            const setup = requireCallable(plugin.setup, 'opencode setup')
            const shellHook = vi.fn()
            const sessionHook = vi.fn()
            const eventSubscribe = vi.fn()
            const dataListen = vi.fn()
            const disposeServer = await callAsyncDisposer(setup, {
              shell: { hook: shellHook },
              session: { hook: sessionHook, get: vi.fn() },
              event: { subscribe: eventSubscribe }
            })
            await disposeServer()
            const disposeTui = await callAsyncDisposer(setup, {
              shell: { hook: shellHook },
              ui: { router: { current: () => ({ type: 'home' }) } },
              data: { listen: dataListen, session: { status: vi.fn(), root: vi.fn() } }
            })
            await disposeTui()
            expect(shellHook).not.toHaveBeenCalled()
            expect(sessionHook).not.toHaveBeenCalled()
            expect(eventSubscribe).not.toHaveBeenCalled()
            expect(dataListen).not.toHaveBeenCalled()
          }
        }
        expect(runtime.fsCalls).not.toHaveBeenCalled()
        expect(runtime.fetchMock).not.toHaveBeenCalled()
        expect(runtime.setIntervalMock).not.toHaveBeenCalled()
      }
    }
  )

  it('gates derived legacy OpenCode attach TUI outside Orca', async () => {
    const dir = createIsolatedDir('orca-opencode-tui-')
    const pluginsDir = join(dir, 'plugins')
    writeOpenCodeTuiPlugin(pluginsDir, ORCA_OPENCODE_PLUGIN_FILE, getOpenCodePluginSource())
    const tuiSource = readFileSync(
      join(pluginsDir, openCodeTuiPluginDirName(ORCA_OPENCODE_PLUGIN_FILE), 'tui.js'),
      'utf8'
    )
    const runtime = loadEmittedModule(tuiSource, {
      env: ENDPOINT_ONLY_ENV,
      argv: ['opencode', 'attach']
    })
    const plugin = requireRecord(runtime.exports.default, 'opencode tui export')
    const tui = requireCallable(plugin.tui, 'opencode legacy tui')
    const onEvent = vi.fn()
    const onDispose = vi.fn()
    const dispose = await callAsyncDisposer(tui, {
      app: { version: '1.4.0' },
      state: { session: { get: vi.fn(), status: vi.fn() } },
      event: { on: onEvent },
      lifecycle: { onDispose }
    })
    await dispose()

    expect(onEvent).not.toHaveBeenCalled()
    expect(onDispose).not.toHaveBeenCalled()
    expect(runtime.fsCalls).not.toHaveBeenCalled()
    expect(runtime.setIntervalMock).not.toHaveBeenCalled()
  })

  it('preserves managed-account shell XDG overlay without status registration when pane is absent', async () => {
    const runtime = loadEmittedModule(getOpenCodePluginSource(), {
      env: managedXdgEnv(ENDPOINT_ONLY_ENV)
    })
    const plugin = requireRecord(runtime.exports.default, 'opencode v2 export')
    const server = requireCallable(plugin.server, 'opencode server')
    const setup = requireCallable(plugin.setup, 'opencode setup')

    const v1Hooks = await callAsyncRecord(server, {})
    expect(Object.keys(v1Hooks)).toEqual(['shell.env'])
    const overlay: Record<string, string> = {}
    const shellEnv = requireCallable(v1Hooks['shell.env'], 'shell.env hook')
    await shellEnv({}, { env: overlay })
    expect(overlay).toEqual({
      XDG_DATA_HOME: '/host/share',
      XDG_STATE_HOME: '/home/dev/.local/state'
    })

    const shellDispose = vi.fn()
    let createBeforeCb: ((event: { env: Record<string, string | undefined> }) => void) | undefined
    const shellHook = vi.fn(async (_name: string, cb: typeof createBeforeCb) => {
      createBeforeCb = cb
      return { dispose: shellDispose }
    })
    const sessionHook = vi.fn()
    const eventSubscribe = vi.fn()
    const dispose = await callAsyncDisposer(setup, {
      shell: { hook: shellHook },
      session: { hook: sessionHook, get: vi.fn() },
      event: { subscribe: eventSubscribe }
    })

    expect(shellHook).toHaveBeenCalledTimes(1)
    expect(sessionHook).not.toHaveBeenCalled()
    expect(eventSubscribe).not.toHaveBeenCalled()
    const childEnv = managedXdgEnv()
    createBeforeCb?.({ env: childEnv })
    expect(childEnv.XDG_DATA_HOME).toBe('/host/share')
    expect('XDG_STATE_HOME' in childEnv).toBe(false)

    await dispose()
    expect(shellDispose).toHaveBeenCalledTimes(1)
    expect(runtime.fsCalls).not.toHaveBeenCalled()
    expect(runtime.fetchMock).not.toHaveBeenCalled()
  })

  it('does not register managed XDG overlay when ORCA_DATA_ACCOUNT_DATA_HOME does not match XDG_DATA_HOME', async () => {
    const runtime = loadEmittedModule(getOpenCodePluginSource(), {
      env: managedXdgEnv({ XDG_DATA_HOME: '/some/other/dir' })
    })
    const plugin = requireRecord(runtime.exports.default, 'opencode v2 export')
    const server = requireCallable(plugin.server, 'opencode server')
    const setup = requireCallable(plugin.setup, 'opencode setup')
    const shellHook = vi.fn()
    expect(await callAsyncRecord(server, {})).toEqual({})
    const dispose = await callAsyncDisposer(setup, { shell: { hook: shellHook } })
    await dispose()
    expect(shellHook).not.toHaveBeenCalled()
  })

  it('preserves OpenCode 2 status delivery and hot disposal when ORCA_PANE_KEY is present', async () => {
    const runtime = loadEmittedModule(getOpenCodePluginSource(), {
      env: {
        ORCA_PANE_KEY: 'pane-1',
        ORCA_AGENT_HOOK_PORT: '4321',
        ORCA_AGENT_HOOK_TOKEN: 'tok'
      },
      failIo: false
    })
    const plugin = requireRecord(runtime.exports.default, 'opencode v2 export')
    const setup = requireCallable(plugin.setup, 'opencode setup')
    const promptDispose = vi.fn()
    const sessionHook = vi.fn(async () => ({ dispose: promptDispose }))
    const dispose = await callAsyncDisposer(setup, {
      session: { hook: sessionHook, get: vi.fn(async () => ({ id: 's1' })) },
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => ({
          async *[Symbol.asyncIterator]() {
            yield { type: 'session.execution.started', data: { sessionID: 's1' } }
            await new Promise<void>((resolve) => {
              if (signal.aborted) {
                resolve()
              } else {
                signal.addEventListener('abort', () => resolve(), { once: true })
              }
            })
          }
        })
      }
    })

    await vi.waitFor(() => expect(runtime.fetchMock).toHaveBeenCalledTimes(1))
    await dispose()
    expect(promptDispose).toHaveBeenCalledTimes(1)
    // Hot reload (sessionsOutliveDispose) must not post a synthetic Idle on dispose.
    expect(runtime.fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('Plugin migration (old -> current -> no-op -> uninstall) preserves user files', () => {
  it('upgrades old managed plugins, is idempotent, removes only managed files, and keeps user files', async () => {
    const root = createIsolatedDir('orca-plugin-migrate-')
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('CODEX_HOME', join(root, '.codex'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, '.claude'))
    vi.stubEnv('XDG_CONFIG_HOME', join(root, '.config'))

    // Amp: old -> current -> no-op -> uninstall
    const ampService = new AmpHookService()
    const ampPluginPath = join(root, '.config', 'amp', 'plugins', AMP_PLUGIN_FILE)
    mkdirSync(join(root, '.config', 'amp', 'plugins'), { recursive: true })
    writeFileSync(ampPluginPath, `// ${AMP_PLUGIN_MARKER}\nexport default function () {}\n`, 'utf8')
    expect((await ampService.install()).state).toBe('installed')
    const ampCurrent = readFileSync(ampPluginPath, 'utf8')
    expect(ampCurrent).toContain('if (!process.env.ORCA_PANE_KEY) return')
    expect((await ampService.install()).state).toBe('installed')
    expect(readFileSync(ampPluginPath, 'utf8')).toBe(ampCurrent)
    expect(ampService.remove().state).toBe('not_installed')
    expect(existsSync(ampPluginPath)).toBe(false)

    // Pi: old -> current -> no-op, preserves user-owned prefill, uninstall removes only managed
    const piService = new PiTitlebarExtensionService()
    const piAgentDir = join(root, '.pi', 'agent')
    const piExtDir = join(piAgentDir, 'extensions')
    mkdirSync(piExtDir, { recursive: true })
    const userPrefill = '// user prefill\nexport default function () {}\n'
    writeFileSync(join(piExtDir, ORCA_PI_PREFILL_EXTENSION_FILE), userPrefill, 'utf8')
    writeFileSync(
      join(piExtDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE),
      `// ${ORCA_MANAGED_EXTENSION_MARKER}\nexport default function () {}\n`,
      'utf8'
    )
    piService.installManagedExtensions(piAgentDir, 'pi')
    const piCurrent = readFileSync(join(piExtDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE), 'utf8')
    expect(piCurrent).toContain(
      'if (!process.env.ORCA_PANE_KEY && !(process.env.ORCA_STRUCTURED_SESSION && !isOmpRuntime())) return'
    )
    expect(readFileSync(join(piExtDir, ORCA_PI_PREFILL_EXTENSION_FILE), 'utf8')).toBe(userPrefill)
    piService.installManagedExtensions(piAgentDir, 'pi')
    expect(readFileSync(join(piExtDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE), 'utf8')).toBe(
      piCurrent
    )
    await removePluginHookFiles({
      homeDir: root,
      openCodeConfigDir: join(root, '.config', 'opencode'),
      agents: ['pi']
    })
    expect(existsSync(join(piExtDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE))).toBe(false)
    expect(existsSync(join(piExtDir, ORCA_PI_EXTENSION_FILE))).toBe(false)
    expect(readFileSync(join(piExtDir, ORCA_PI_PREFILL_EXTENSION_FILE), 'utf8')).toBe(userPrefill)

    // OpenCode: old -> current -> no-op -> uninstall, preserves sibling user plugin
    const ocDir = join(root, '.config', 'opencode')
    const ocPluginsDir = join(ocDir, 'plugins')
    mkdirSync(ocPluginsDir, { recursive: true })
    const userOcPlugin = join(ocPluginsDir, 'user-custom.js')
    writeFileSync(userOcPlugin, 'export default {}\n', 'utf8')
    const ocManagedPath = join(ocPluginsDir, ORCA_OPENCODE_PLUGIN_FILE)
    writeFileSync(ocManagedPath, '// old ORCA_AGENT_HOOK_ plugin\nexport default {}\n', 'utf8')
    const installOpenCode = () =>
      writeOpenCodePluginConfig({
        configDir: ocDir,
        ownership: 'canonical',
        pluginFileName: ORCA_OPENCODE_PLUGIN_FILE,
        getSource: getOpenCodePluginSource,
        installsTuiPlugin: true,
        tuiOnlyDirectory: undefined
      })
    installOpenCode()
    const ocCurrent = readFileSync(ocManagedPath, 'utf8')
    const ocTuiPath = join(
      ocPluginsDir,
      openCodeTuiPluginDirName(ORCA_OPENCODE_PLUGIN_FILE),
      'tui.js'
    )
    expect(ocCurrent).toContain('if (!process.env.ORCA_PANE_KEY)')
    expect(readFileSync(ocTuiPath, 'utf8')).toContain(
      'if (!process.env.ORCA_PANE_KEY) return noop;'
    )
    installOpenCode()
    expect(readFileSync(ocManagedPath, 'utf8')).toBe(ocCurrent)
    await removePluginHookFiles({ homeDir: root, openCodeConfigDir: ocDir, agents: ['opencode'] })
    expect(existsSync(ocManagedPath)).toBe(false)
    expect(existsSync(ocTuiPath)).toBe(false)
    expect(existsSync(userOcPlugin)).toBe(true)
  })
})
