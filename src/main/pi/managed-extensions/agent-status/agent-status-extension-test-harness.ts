import { EventEmitter } from 'node:events'
import * as nodePath from 'node:path'
import { createContext, runInContext } from 'node:vm'
// TypeScript 7 is a native CLI; transpile tests still need the legacy JavaScript API.
import ts from 'typescript-api'
import { assert, vi } from 'vitest'

import { getPiAgentStatusExtensionSource } from './agent-status-extension-source'

export type HookContext = {
  hasUI?: boolean
  ui?: {
    setEditorText?: (text: string) => void
    getEditorText?: () => string
    notify?: (message: string, level: string) => void
    setStatus?: (key: string, text: string | undefined) => void
    onTerminalInput?: (handler: (data: string) => { consume?: boolean } | undefined) => () => void
  }
  isIdle?: () => boolean
  getAsyncJobSnapshot?: () => { running: { type: string; agentId?: string; label: string }[] }
  resolvePlanReview?: (reviewId: string, choice: string) => boolean
  model?: { provider?: unknown; id?: unknown } | null
  modelRegistry?: { getAvailable: () => { provider: string; id: string }[] }
  sessionManager?: {
    getSessionId?: () => unknown
    getSessionFile?: () => unknown
    getHeader?: () => unknown
  }
}

type PiEventBus = {
  on: (name: string, listener: (event: unknown) => void) => unknown
}

export type HookHandler = (event?: unknown, context?: HookContext) => Promise<void> | void

type FakeCurlChild = {
  kill: ReturnType<typeof vi.fn>
  emit: (event: string, ...args: unknown[]) => boolean
  on: ReturnType<typeof vi.fn>
  stdin: { on: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }
}

export type AgentStatusExtensionHarness = {
  setModelMock: ReturnType<typeof vi.fn>
  commands: Record<string, { handler: (args: string, context: HookContext) => Promise<void> }>
  killMock: ReturnType<typeof vi.fn>
  fetchMock: ReturnType<typeof vi.fn>
  spawnMock: ReturnType<typeof vi.fn>
  spawnedChildren: FakeCurlChild[]
  fsMock: {
    existsSync: ReturnType<typeof vi.fn>
    readFileSync: ReturnType<typeof vi.fn>
    statSync: ReturnType<typeof vi.fn>
  }
  handlers: Record<string, HookHandler>
  processEnv: Record<string, string | undefined>
  callHook: (name: string, event?: unknown, context?: HookContext) => Promise<void>
  emitPiEvent: (name: string, event: unknown) => void
  piEventListenerCount: (name: string) => number
  reload: () => void
  // /new, resume and fork replace registration and bus while retaining module state.
  replacePiSession: (reason: 'new' | 'resume' | 'fork', targetSessionFile?: string) => Promise<void>
  // /reload also reevaluates the module, preserving globalThis.
  reloadPi: (sources?: string[], afterShutdown?: () => void) => Promise<void>
  rosterSizes: () => number[]
  rosterActive: (key?: 'active' | 'nativeCandidates') => Set<string> | undefined
  rosterDetails: () => Map<string, unknown> | undefined
  // OMP task children share the module factory but use independent event buses.
  registerTaskChild: () => (name: string, event: unknown) => void
}

const BASE_ENV = {
  ORCA_PANE_KEY: 'pane-1',
  ORCA_AGENT_LAUNCH_TOKEN: 'launch-1',
  ORCA_TAB_ID: 'tab-1',
  ORCA_WORKTREE_ID: 'tree-1',
  ORCA_AGENT_HOOK_PORT: '4321',
  ORCA_AGENT_HOOK_TOKEN: 'token-1',
  ORCA_AGENT_HOOK_ENV: 'env-1',
  ORCA_AGENT_HOOK_VERSION: '1.2.3'
} satisfies Record<string, string>

// Ownership is PID-based; reload and child tests need distinct stable identities.
export const AGENT_STATUS_EXTENSION_SELF_PID = 4242

const transpiledExtensionSources = new Map<string, string>()

function transpileExtensionSource(source: string): string {
  const cached = transpiledExtensionSources.get(source)
  if (cached !== undefined) {
    return cached
  }
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
  transpiledExtensionSources.set(source, output)
  return output
}

type HookAnswer = { ok: boolean; headers?: Headers }

export function createAgentStatusExtensionHarness(args: {
  kind: 'pi' | 'omp' | 'prime-agent'
  extensionSources?: string[]
  killImpl?: (pid: number, signal: number) => void
  env?: Record<string, string | undefined>
  pid?: number
  title?: string
  argv?: readonly string[]
  existsSync?: (path: string) => boolean
  readFileSync?: (path: string, encoding: string) => string
  statSync?: (path: string) => {
    mtimeMs: number
    size: number
    ino: number
    isFile?: () => boolean
  }
  accessSync?: (path: string, mode?: number) => void
  mkdtempSync?: (prefix: string) => string
  chmodSync?: (path: string, mode: number) => void
  writeFileSync?: (path: string, data: string, options?: unknown) => void
  rmSync?: (path: string, options?: unknown) => void
  execFileSync?: (program: string, args: readonly string[], options?: unknown) => string
  tmpdir?: string
  curlExitCode?: number | null
  fetchImpl?: (...params: Parameters<typeof fetch>) => Promise<HookAnswer>
  seedEventBus?: (bus: EventEmitter) => void
  // OMP hands extensions its package exports as `pi.pi`.
  ompModule?: unknown
  // Pi versions before 0.84 shared one event bus across registrations.
  sharedEventBus?: boolean
}): AgentStatusExtensionHarness {
  const fetchMock = vi.fn(args.fetchImpl ?? (async (): Promise<HookAnswer> => ({ ok: true })))
  // The extension posts over a plain socket; each post is read and answered here as a fetch call.
  const connectMock = (port: number, hostname: string) => {
    const socket = new EventEmitter()
    const write = (request: string): void => {
      const [head = '', body = ''] = request.split('\r\n\r\n')
      const [requestLine = '', ...headerLines] = head.split('\r\n')
      const [method, pathname] = requestLine.split(' ')
      const headers = Object.fromEntries(headerLines.map((line) => line.split(': ')))
      void fetchMock(`http://${hostname}:${port}${pathname}`, { method, headers, body }).then(
        ({ ok, headers: answered }) => {
          const lines = [...(answered ?? [])].map(([name, value]) => `${name}: ${value}\r\n`)
          socket.emit('data', Buffer.from(`HTTP/1.1 ${ok ? 200 : 500}\r\n${lines.join('')}\r\n`))
        },
        (error) => socket.emit('error', error)
      )
    }
    return Object.assign(socket, { write, destroy: () => {} })
  }

  const spawnedChildren: FakeCurlChild[] = []
  const spawnMock = vi.fn(() => {
    const emitter = new EventEmitter()
    const child: FakeCurlChild = {
      emit: emitter.emit.bind(emitter),
      kill: vi.fn(() => emitter.emit('close', null)),
      on: vi.fn(emitter.on.bind(emitter)),
      stdin: {
        on: vi.fn(),
        end: vi.fn()
      }
    }
    spawnedChildren.push(child)
    if (args.curlExitCode !== null) {
      void Promise.resolve().then(() => emitter.emit('close', args.curlExitCode ?? 0))
    }
    return child
  })

  const fsMock = {
    constants: { X_OK: 1 },
    existsSync: vi.fn(args.existsSync ?? (() => false)),
    statSync: vi.fn(
      args.statSync ??
        ((path: string) => {
          throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
        })
    ),
    accessSync: vi.fn(args.accessSync ?? (() => undefined)),
    readFileSync: vi.fn(
      args.readFileSync ??
        ((path: string) => {
          throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
        })
    ),
    mkdtempSync: vi.fn(args.mkdtempSync ?? ((prefix: string) => `${prefix}tmp`)),
    chmodSync: vi.fn(args.chmodSync ?? (() => undefined)),
    writeFileSync: vi.fn(args.writeFileSync ?? (() => undefined)),
    rmSync: vi.fn(args.rmSync ?? (() => undefined))
  }
  const execFileSyncMock = vi.fn(
    args.execFileSync ??
      (() => {
        throw Object.assign(new Error('ENOENT: wslpath'), { code: 'ENOENT' })
      })
  )

  const module: {
    exports: {
      default?: (pi: {
        on: (name: string, handler: HookHandler) => void
        registerCommand: (
          name: string,
          command: { handler: (args: string, context: HookContext) => Promise<void> }
        ) => void
        setModel: (model: unknown) => Promise<boolean>
        events?: PiEventBus
        pi?: unknown
      }) => void
    }
  } = { exports: {} }
  const requireMock = vi.fn((specifier: string) => {
    if (specifier === 'fs') {
      return fsMock
    }
    if (specifier === 'child_process') {
      return { spawn: spawnMock, execFileSync: execFileSyncMock }
    }
    if (specifier === 'path') {
      return nodePath
    }
    if (specifier === 'os') {
      return { tmpdir: () => args.tmpdir ?? '/tmp' }
    }
    if (specifier === 'node:net') {
      return { connect: connectMock }
    }
    throw new Error(`unexpected require(${specifier})`)
  })

  const killMock = vi.fn(args.killImpl ?? (() => undefined))
  const processMock = {
    kill: killMock,
    env: {
      ...BASE_ENV,
      ...(args.kind === 'prime-agent' ? { PRIME_AGENT_INTERNAL_DAEMON_WORKER: '1' } : {}),
      ...args.env
    },
    pid: args.pid ?? AGENT_STATUS_EXTENSION_SELF_PID,
    title: args.title ?? 'node',
    argv: args.argv ?? ['node', '/usr/bin/orca']
  }

  const context: Record<string, unknown> & {
    __orcaPiSubagents?: {
      active: Set<string>
      nativeCandidates?: Set<string>
      details?: Map<string, unknown>
      exited?: Set<string>
    }
  } = {
    module,
    exports: module.exports,
    require: requireMock,
    process: processMock,
    console: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
    Promise,
    Buffer,
    URL,
    AbortController,
    Date,
    setTimeout,
    clearTimeout
  }
  context.globalThis = context

  const sources = args.extensionSources ?? [getPiAgentStatusExtensionSource(args.kind)]
  const outputs = sources.map(transpileExtensionSource)
  createContext(context)
  // Wrap evaluations so reload can reuse the same VM realm.
  const evaluateModule = (output: string): NonNullable<typeof module.exports.default> => {
    runInContext(`(function () {\n${output}\n})()`, context)
    const factory = module.exports.default
    if (!factory) {
      throw new Error('expected default export from generated source')
    }
    return factory
  }
  let extensions = outputs.map(evaluateModule)

  const handlers: Record<string, HookHandler> = {}
  // Pi invokes handlers in registration order.
  let handlerLists: Record<string, HookHandler[]> = {}
  let piEvents = new EventEmitter()
  let busSubscriptions: [string, (event: unknown) => void][] = []
  const commands: AgentStatusExtensionHarness['commands'] = {}
  const setModelMock = vi.fn(async (_model: unknown) => true)
  const registerInto = (
    target: Record<string, HookHandler>,
    events: () => PiEventBus = () => piEvents
  ): void => {
    for (const key of Object.keys(target)) {
      delete target[key]
    }
    handlerLists = {}
    for (const register of extensions) {
      register({
        registerCommand: (name, command) => {
          commands[name] = command
        },
        setModel: setModelMock,
        events: events(),
        pi: args.ompModule,
        on(name: string, handler: HookHandler) {
          target[name] = handler
          ;(handlerLists[name] ??= []).push(handler)
        }
      })
    }
  }
  const callHook: AgentStatusExtensionHarness['callHook'] = async (name, event, hookContext) => {
    for (const handler of handlerLists[name] ?? []) {
      await handler(event, hookContext)
    }
  }
  // Replacing a registration removes its subscriptions and per-bus stored state.
  const registerLikePi = (): void => {
    for (const [name, listener] of busSubscriptions) {
      piEvents.off(name, listener)
    }
    busSubscriptions = []
    registerInto(handlers, () => ({
      on(name: string, listener: (event: unknown) => void) {
        piEvents.on(name, listener)
        busSubscriptions.push([name, listener])
        return () => piEvents.off(name, listener)
      }
    }))
  }
  args.seedEventBus?.(piEvents)
  if (args.kind === 'pi' && !args.sharedEventBus) {
    registerLikePi()
  } else {
    registerInto(handlers)
  }

  return {
    setModelMock,
    commands,
    fetchMock,
    killMock,
    spawnMock,
    spawnedChildren,
    fsMock,
    handlers,
    processEnv: processMock.env,
    callHook,
    emitPiEvent: (name, event) => piEvents.emit(name, event),
    piEventListenerCount: (name) => piEvents.listenerCount(name),
    reload: () => registerInto(handlers),
    replacePiSession: async (reason, targetSessionFile) => {
      await callHook('session_shutdown', { reason, targetSessionFile })
      piEvents = new EventEmitter()
      registerLikePi()
    },
    registerTaskChild: () => {
      const leadHandlerLists = handlerLists
      const childBus = new EventEmitter()
      registerInto({}, () => childBus)
      handlerLists = leadHandlerLists
      return (name, event) => childBus.emit(name, event)
    },
    rosterActive: (key = 'active') => context.__orcaPiSubagents?.[key],
    rosterDetails: () => context.__orcaPiSubagents?.details,
    rosterSizes: () => {
      const roster = context.__orcaPiSubagents
      assert.isDefined(roster, 'Missing Pi roster')
      return [roster.active.size, roster.details?.size ?? 0, roster.exited?.size ?? 0]
    },
    reloadPi: async (sources, afterShutdown) => {
      await callHook('session_shutdown', { reason: 'reload' })
      afterShutdown?.()
      extensions = (sources?.map(transpileExtensionSource) ?? outputs).map(evaluateModule)
      registerLikePi()
    }
  }
}
