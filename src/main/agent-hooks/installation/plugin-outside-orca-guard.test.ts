import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAmpPluginSource } from '../../amp/agent-status-plugin-source'
import { ORCA_OPENCODE_PLUGIN_FILE } from '../../opencode/status-hooks/overlay-dir-names'
import {
  getOpenCode2PluginSource,
  getOpenCodeFamilyPluginSource,
  getOpenCodePluginSource
} from '../../opencode/status-hooks/plugin-source/status-plugin-module-source'
import { createAgentStatusExtensionHarness } from '../../pi/managed-extensions/agent-status/agent-status-extension-test-harness'
import { getPiPrefillExtensionSource } from '../../pi/managed-extensions/prefill-extension-source'
import {
  openCodeTuiPluginDirName,
  writeOpenCodeTuiPlugin
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'

const tempDirs: string[] = []

function createTempFixtureDir(prefix: string): string {
  const tempRoot = realpathSync(tmpdir())
  const realHome = realpathSync(homedir())
  const dir = mkdtempSync(join(tempRoot, prefix))
  const resolved = realpathSync(dir)
  if (!resolved.startsWith(`${tempRoot}${sep}`) || resolved === realHome) {
    throw new Error(`Refusing unsafe temp fixture path: ${resolved}`)
  }
  tempDirs.push(resolved)
  return resolved
}

afterEach(() => {
  vi.useRealTimers()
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

function requireCallable(value: unknown, label: string): (...args: unknown[]) => unknown {
  if (typeof value !== 'function') {
    throw new Error(`Expected ${label} to be a function`)
  }
  return (...args: unknown[]) => Reflect.apply(value, undefined, args)
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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
  env: Record<string, string | undefined>
  fsCalls: ReturnType<typeof vi.fn>
  fetchMock: ReturnType<typeof vi.fn>
  setTimeoutMock: ReturnType<typeof vi.fn>
  setIntervalMock: ReturnType<typeof vi.fn>
}

function loadEmittedModule(
  source: string,
  options: { env: Record<string, string | undefined>; argv?: string[] }
): SentinelRuntime {
  const fsCalls = vi.fn((op: string, path: string) => {
    throw new Error(`unexpected ${op}(${path}) outside Orca`)
  })
  const fsMock = {
    statSync: (path: string) => fsCalls('statSync', path),
    readFileSync: (path: string) => fsCalls('readFileSync', path),
    existsSync: (path: string) => fsCalls('existsSync', path)
  }
  const fetchMock = vi.fn(async () => {
    throw new Error('unexpected fetch outside Orca')
  })
  const setTimeoutMock = vi.fn(() => {
    throw new Error('unexpected setTimeout outside Orca')
  })
  const setIntervalMock = vi.fn(() => {
    throw new Error('unexpected setInterval outside Orca')
  })
  const env: Record<string, string | undefined> = { ...options.env }
  const module: { exports: Record<string, unknown> } = { exports: {} }
  const context: Record<string, unknown> = {
    module,
    exports: module.exports,
    require: (specifier: string) => {
      if (specifier === 'fs' || specifier === 'node:fs') {
        return fsMock
      }
      throw new Error(`unexpected require(${specifier})`)
    },
    process: {
      env,
      argv: options.argv ?? ['node', '/usr/bin/agent'],
      title: 'node',
      pid: 5150,
      platform: 'linux',
      cwd: () => '/tmp/worktree',
      kill: () => {
        throw new Error('unexpected process.kill outside Orca')
      }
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
  return { exports: module.exports, env, fsCalls, fetchMock, setTimeoutMock, setIntervalMock }
}

const ENDPOINT_ONLY_ENV = {
  ORCA_AGENT_HOOK_ENDPOINT: '/nonexistent/sentinel/endpoint.env',
  ORCA_AGENT_HOOK_PORT: '4321',
  ORCA_AGENT_HOOK_TOKEN: 'secret-token'
}

const MANAGED_DATA = '/managed'
const MANAGED_STATE = '/managed-state'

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
      XDG_DATA_HOME: '/host',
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
})

describe('Pi / OMP / Prime Agent extensions outside Orca', () => {
  it.each(['pi', 'omp', 'prime-agent'] as const)(
    '%s agent-status registers nothing and leaves owner state untouched without ORCA_PANE_KEY',
    (kind) => {
      vi.useFakeTimers()
      for (const paneKey of [undefined, '']) {
        const harness = createAgentStatusExtensionHarness({
          kind,
          env: {
            ORCA_PANE_KEY: paneKey,
            ORCA_AGENT_HOOK_ENDPOINT: '/nonexistent/sentinel/endpoint.env',
            ORCA_PI_STATUS_OWNED: '9999',
            ORCA_PRIME_AGENT_STATUS_OWNED: '9999',
            ORCA_OMP_PREFILL: 'draft prompt'
          }
        })

        expect(Object.keys(harness.handlers)).toEqual([])
        expect(Object.keys(harness.commands)).toEqual([])
        expect(harness.piEventListenerCount('subagent:async-started')).toBe(0)
        expect(harness.killMock).not.toHaveBeenCalled()
        expect(harness.processEnv.ORCA_PI_STATUS_OWNED).toBe('9999')
        expect(harness.processEnv.ORCA_PRIME_AGENT_STATUS_OWNED).toBe('9999')
        expect(harness.fsMock.statSync).not.toHaveBeenCalled()
        expect(harness.fetchMock).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
      }
    }
  )

  it('keeps Pi native-chat child roster publish under ORCA_STRUCTURED_SESSION with zero hook I/O or timers', async () => {
    vi.useFakeTimers()
    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      env: {
        ORCA_PANE_KEY: undefined,
        ORCA_STRUCTURED_SESSION: '1',
        ORCA_AGENT_HOOK_ENDPOINT: '/nonexistent/sentinel/endpoint.env'
      }
    })

    const setStatus = vi.fn()
    await harness.callHook('session_start', {}, { hasUI: true, ui: { setStatus } })
    await harness.callHook('agent_start')
    harness.emitPiEvent('subagent:async-started', {
      runId: 'sub-1',
      agent: 'worker',
      description: 'inspect'
    })
    await Promise.resolve()

    expect(setStatus).toHaveBeenCalledWith(
      'orca-subagents',
      expect.stringContaining('"id":"sub-1"')
    )
    expect(harness.fsMock.statSync).not.toHaveBeenCalled()
    expect(harness.fsMock.readFileSync).not.toHaveBeenCalled()
    expect(harness.fetchMock).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not admit bare-shell OMP under ORCA_STRUCTURED_SESSION without ORCA_PANE_KEY', () => {
    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      env: { ORCA_PANE_KEY: undefined, ORCA_STRUCTURED_SESSION: '1' },
      argv: ['node', '/usr/local/bin/omp']
    })

    expect(Object.keys(harness.handlers)).toEqual([])
    expect(harness.fsMock.statSync).not.toHaveBeenCalled()
  })

  it.each(['pi', 'omp'] as const)(
    '%s standalone prefill registers nothing outside Orca',
    (kind) => {
      const runtime = loadEmittedModule(getPiPrefillExtensionSource(kind), {
        env: { ORCA_PI_PREFILL: 'hello', ORCA_OMP_PREFILL: 'hello' }
      })
      const on = vi.fn()
      requireCallable(runtime.exports.default, `${kind} prefill export`)({ on })

      expect(on).not.toHaveBeenCalled()
      expect(runtime.env.ORCA_PI_PREFILL).toBe('hello')
      expect(runtime.env.ORCA_OMP_PREFILL).toBe('hello')
    }
  )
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
          expect(await callAsyncRecord(requireCallable(plugin.server, 'server'), {})).toEqual({})
          if (plugin.setup !== undefined) {
            const setup = requireCallable(plugin.setup, 'setup')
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
    const dir = createTempFixtureDir('orca-opencode-tui-')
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
    const onEvent = vi.fn()
    const onDispose = vi.fn()
    const dispose = await callAsyncDisposer(requireCallable(plugin.tui, 'legacy tui'), {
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
    const v1Hooks = await callAsyncRecord(requireCallable(plugin.server, 'server'), {})
    expect(Object.keys(v1Hooks)).toEqual(['shell.env'])
    const overlay: Record<string, string> = {}
    await requireCallable(v1Hooks['shell.env'], 'shell.env')({}, { env: overlay })
    expect(overlay).toEqual({
      XDG_DATA_HOME: '/host',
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
    const dispose = await callAsyncDisposer(requireCallable(plugin.setup, 'setup'), {
      shell: { hook: shellHook },
      session: { hook: sessionHook, get: vi.fn() },
      event: { subscribe: eventSubscribe }
    })

    expect(shellHook).toHaveBeenCalledTimes(1)
    expect(sessionHook).not.toHaveBeenCalled()
    expect(eventSubscribe).not.toHaveBeenCalled()
    const childEnv = managedXdgEnv()
    createBeforeCb?.({ env: childEnv })
    expect(childEnv.XDG_DATA_HOME).toBe('/host')
    expect('XDG_STATE_HOME' in childEnv).toBe(false)

    await dispose()
    expect(shellDispose).toHaveBeenCalledTimes(1)
    expect(runtime.fsCalls).not.toHaveBeenCalled()
    expect(runtime.fetchMock).not.toHaveBeenCalled()
  })

  it.each([undefined, 'pane-1'])(
    'restores managed shell XDG and disposes cleanly on agent mismatch (missing sibling, pane=%j)',
    async (paneKey) => {
      const runtime = loadEmittedModule(getOpenCodePluginSource(), {
        env: managedXdgEnv({
          ...ENDPOINT_ONLY_ENV,
          ORCA_OPENCODE_AGENT: 'opencode2',
          ...(paneKey !== undefined ? { ORCA_PANE_KEY: paneKey } : {})
        }),
        argv: ['opencode', 'serve']
      })
      const plugin = requireRecord(runtime.exports.default, 'opencode v2 export')
      const shellDispose = vi.fn()
      let createBeforeCb: ((event: { env: Record<string, string | undefined> }) => void) | undefined
      const shellHook = vi.fn(async (_name: string, cb: typeof createBeforeCb) => {
        createBeforeCb = cb
        return { dispose: shellDispose }
      })
      const sessionHook = vi.fn()
      const eventSubscribe = vi.fn()

      const dispose = await callAsyncDisposer(requireCallable(plugin.setup, 'setup'), {
        shell: { hook: shellHook },
        session: { hook: sessionHook, get: vi.fn() },
        event: { subscribe: eventSubscribe }
      })

      expect(shellHook).toHaveBeenCalledTimes(1)
      expect(sessionHook).not.toHaveBeenCalled()
      expect(eventSubscribe).not.toHaveBeenCalled()
      const childEnv = managedXdgEnv()
      createBeforeCb?.({ env: childEnv })
      expect(childEnv.XDG_DATA_HOME).toBe('/host')
      expect('XDG_STATE_HOME' in childEnv).toBe(false)

      await dispose()
      expect(shellDispose).toHaveBeenCalledTimes(1)
      expect(runtime.fsCalls).not.toHaveBeenCalled()
      expect(runtime.fetchMock).not.toHaveBeenCalled()
    }
  )

  it('does not register managed XDG overlay when ORCA_DATA_ACCOUNT_DATA_HOME does not match XDG_DATA_HOME', async () => {
    const runtime = loadEmittedModule(getOpenCodePluginSource(), {
      env: managedXdgEnv({ XDG_DATA_HOME: '/some/other/dir' })
    })
    const plugin = requireRecord(runtime.exports.default, 'opencode v2 export')
    const shellHook = vi.fn()

    expect(await callAsyncRecord(requireCallable(plugin.server, 'server'), {})).toEqual({})
    const dispose = await callAsyncDisposer(requireCallable(plugin.setup, 'setup'), {
      shell: { hook: shellHook }
    })
    await dispose()
    expect(shellHook).not.toHaveBeenCalled()
  })
})
