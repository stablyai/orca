import { rmSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAmpPluginSource } from '../../amp/agent-status-plugin-source'

const tempDirs: string[] = []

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

type SentinelRuntime = {
  exports: Record<string, unknown>
  env: Record<string, string | undefined>
  fsCalls: ReturnType<typeof vi.fn>
  connectMock: ReturnType<typeof vi.fn>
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
  const connectMock = vi.fn(() => {
    throw new Error('unexpected connection outside Orca')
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
      if (specifier === 'node:net') {
        return { connect: connectMock }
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
  return { exports: module.exports, env, fsCalls, connectMock, setTimeoutMock, setIntervalMock }
}

const ENDPOINT_ONLY_ENV = {
  ORCA_AGENT_HOOK_ENDPOINT: '/nonexistent/sentinel/endpoint.env',
  ORCA_AGENT_HOOK_PORT: '4321',
  ORCA_AGENT_HOOK_TOKEN: 'secret-token'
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
      expect(runtime.connectMock).not.toHaveBeenCalled()
      expect(runtime.setTimeoutMock).not.toHaveBeenCalled()
    }
  )
})
