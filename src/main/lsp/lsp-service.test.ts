import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  LspDocumentContext,
  LspHover,
  LspLocation,
  LspRequestContext
} from '../../shared/lsp-types'
import { diagnoseJdtlsStartupFailure } from './lsp-jdtls-startup-diagnosis'

const mocks = vi.hoisted(() => {
  const instances: MockLspProcessSession[] = []
  let onCreateSession: ((session: MockLspProcessSession) => void) | null = null
  const resolveLanguageServerCommandMock = vi.fn()
  const resolveJavaLombokAgentMock = vi.fn<
    () => Promise<{
      detected: boolean
      jarPath: string | null
      version: string | null
      rejectedJars: {
        jarPath: string
        version: string
        reason: 'unknown-version' | 'sha256-mismatch'
        sha256?: string
      }[]
    }>
  >(async () => ({
    detected: false,
    jarPath: null,
    version: null,
    rejectedJars: []
  }))
  type MockBrowserWindow = {
    isDestroyed: () => boolean
    webContents: { send: ReturnType<typeof vi.fn> }
  }
  const getAllWindowsMock = vi.fn<() => MockBrowserWindow[]>(() => [])

  class MockLspProcessSession {
    readonly options: Record<string, unknown>
    readonly documents = new Set<string>()
    disposed = false
    readonly initialize = vi.fn(async () => undefined)
    readonly openDocument = vi.fn(async (filePath: string) => {
      this.documents.add(filePath)
    })
    readonly changeDocument = vi.fn(async (filePath: string) => {
      this.documents.add(filePath)
    })
    readonly closeDocument = vi.fn(async (filePath: string) => {
      this.documents.delete(filePath)
    })
    readonly dispose = vi.fn(async (): Promise<'unverified' | void> => {
      this.disposed = true
    })
    readonly isDisposed = vi.fn(() => this.disposed)
    readonly completion = vi.fn(async () => null)
    readonly hover = vi.fn<() => Promise<LspHover | null>>(async () => null)
    readonly references = vi.fn(async () => [])
    readonly definition = vi.fn<() => Promise<LspLocation[]>>(async () => [])
    readonly getOpenDocumentCount = vi.fn(() => this.documents.size)
    readonly getStats = vi.fn(() => ({
      startedAt: 0,
      initializedAt: 0,
      requestCount: 0,
      notificationCount: 0,
      openDocumentCount: this.documents.size
    }))

    constructor(options: Record<string, unknown> = {}) {
      this.options = options
      instances.push(this)
      onCreateSession?.(this)
    }
  }

  return {
    instances,
    setOnCreateSession: (handler: ((session: MockLspProcessSession) => void) | null) => {
      onCreateSession = handler
    },
    MockLspProcessSession,
    getAllWindowsMock,
    resolveLanguageServerCommandMock,
    resolveJavaLombokAgentMock
  }
})

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: mocks.getAllWindowsMock
  }
}))

import { withLombokAgentArg } from './java-lombok-detection'

vi.mock('./language-server-registry', () => ({
  resolveLanguageServerCommand: mocks.resolveLanguageServerCommandMock
}))

vi.mock('./java-lombok-agent', () => ({
  resolveJavaLombokAgent: mocks.resolveJavaLombokAgentMock,
  withLombokAgentArg
}))

vi.mock('./lsp-process-session', () => ({
  LspProcessSession: mocks.MockLspProcessSession
}))

import { LspService } from './lsp-service'
import {
  LspStartupFailureTracker,
  LspTransportExitError,
  STARTUP_FAILURE_COOLDOWN_MS
} from './lsp-startup-failure'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
} {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function documentArgs(overrides: Partial<LspDocumentContext> = {}): LspDocumentContext {
  return {
    worktreeId: 'wt-1',
    worktreePath: '/repo',
    filePath: '/repo/main.c',
    languageId: 'c',
    content: 'int main(void) { return 0; }',
    ...overrides
  }
}

function requestArgs(overrides: Partial<LspRequestContext> = {}): LspRequestContext {
  return {
    ...documentArgs(),
    content: undefined,
    position: { line: 0, character: 4 },
    ...overrides
  }
}

describe('LspService', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.instances.length = 0
    mocks.setOnCreateSession(null)
    mocks.getAllWindowsMock.mockReset()
    mocks.getAllWindowsMock.mockReturnValue([])
    mocks.resolveLanguageServerCommandMock.mockReset()
    mocks.resolveLanguageServerCommandMock.mockResolvedValue({
      ok: true,
      command: { command: '/usr/bin/clangd', args: [] }
    })
    mocks.resolveJavaLombokAgentMock.mockReset()
    mocks.resolveJavaLombokAgentMock.mockResolvedValue({
      detected: false,
      jarPath: null,
      version: null,
      rejectedJars: []
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('replays tracked Kotlin text before retrying references after a server failure', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ languageId: 'kotlin', content: 'fun expire() {}' }))
    mocks.instances[0].references.mockImplementationOnce(async () => {
      mocks.instances[0].disposed = true
      throw new Error('server exited')
    })
    const args = { ...requestArgs({ languageId: 'kotlin' }), includeDeclaration: true }
    await expect(service.references(args)).resolves.toEqual([])
    expect(mocks.instances[1].openDocument).toHaveBeenCalledWith(
      '/repo/main.c',
      'kotlin',
      'fun expire() {}'
    )
    expect(mocks.instances[1].references).toHaveBeenCalledWith(
      '/repo/main.c',
      args.position,
      true,
      undefined
    )
    await service.disposeAll()
  })

  it('does not start a language-server process when only checking status', async () => {
    const service = new LspService()

    await expect(
      service.getStatus({ worktreePath: '/repo', languageId: 'c' })
    ).resolves.toMatchObject({ state: 'available', languageId: 'c' })

    expect(mocks.instances).toHaveLength(0)
  })

  it('keeps a language server alive while a request runs on it and rearms idle shutdown after', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs())
    const session = mocks.instances[0]
    await service.closeDocument(documentArgs())
    await vi.advanceTimersByTimeAsync(59_000)

    const hover = deferred<LspHover | null>()
    session.hover.mockImplementationOnce(() => hover.promise)
    const pending = service.hover(requestArgs())
    await vi.advanceTimersByTimeAsync(2_000)
    expect(session.dispose).not.toHaveBeenCalled()

    hover.resolve(null)
    await pending
    await vi.advanceTimersByTimeAsync(60_000)
    expect(session.dispose).toHaveBeenCalledTimes(1)
  })

  it('does not let a late failure from a retired session evict its replacement', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int a;' }))
    const retired = mocks.instances[0]
    const lateHover = deferred<undefined>()
    retired.hover.mockImplementationOnce(async () => {
      await lateHover.promise
      throw new Error('server exited')
    })
    const hover = service.hover(requestArgs()).catch((error: unknown) => error)
    retired.changeDocument.mockImplementationOnce(async () => {
      retired.disposed = true
      throw new Error('server exited')
    })
    await service.changeDocument(documentArgs({ content: 'int b;' }))
    expect(mocks.instances).toHaveLength(2)

    lateHover.resolve(undefined)
    await hover

    expect(mocks.instances).toHaveLength(2)
    expect(mocks.instances[1].disposed).toBe(false)
    expect(service.getStats().activeSessions).toBe(1)
    await service.disposeAll()
  })

  it('starts no replacement until a retry after a teardown it could not verify', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int a;' }))
    const crashed = mocks.instances[0]
    crashed.changeDocument.mockImplementationOnce(async () => {
      crashed.disposed = true
      throw new Error('server exited')
    })
    crashed.dispose.mockResolvedValue('unverified')
    const lateHover = deferred<undefined>()
    crashed.hover.mockImplementationOnce(async () => {
      await lateHover.promise
      throw new Error('server exited')
    })
    const hover = service.hover(requestArgs())

    await expect(service.changeDocument(documentArgs({ content: 'int b;' }))).rejects.toThrow(
      'clangd may still be running after it was stopped'
    )
    expect(mocks.instances).toHaveLength(1)

    // Unlike a startup failure, this one does not expire with the cooldown.
    await vi.advanceTimersByTimeAsync(STARTUP_FAILURE_COOLDOWN_MS * 2)
    await expect(service.openDocument(documentArgs({ content: 'int c;' }))).rejects.toThrow(
      'clangd may still be running'
    )
    expect(mocks.instances).toHaveLength(1)

    await service.retryServer({ worktreePath: '/repo', languageId: 'c' })
    await expect(service.openDocument(documentArgs({ content: 'int d;' }))).resolves.toEqual({
      state: 'available',
      languageId: 'c'
    })
    expect(mocks.instances).toHaveLength(2)

    // A late failure of the retired session must not block the server again.
    lateHover.resolve(undefined)
    await expect(hover).resolves.toBeNull()
    await expect(
      service.getStatus({ worktreePath: '/repo', languageId: 'c' })
    ).resolves.toMatchObject({ state: 'available' })
    await service.disposeAll()
  })

  it('keeps an unverified-teardown block when another language on the same server starts', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int a;' }))
    const crashed = mocks.instances[0]
    crashed.changeDocument.mockImplementationOnce(async () => {
      crashed.disposed = true
      throw new Error('server exited')
    })
    crashed.dispose.mockResolvedValueOnce('unverified')
    const initializing = deferred<undefined>()
    mocks.setOnCreateSession((session) => {
      session.initialize.mockImplementationOnce(() => initializing.promise)
    })
    const cpp = service.openDocument(
      documentArgs({ filePath: '/repo/main.cpp', languageId: 'cpp' })
    )
    await vi.advanceTimersByTimeAsync(0)

    await expect(service.changeDocument(documentArgs({ content: 'int b;' }))).rejects.toThrow(
      'clangd may still be running'
    )
    initializing.resolve(undefined)
    await expect(cpp).resolves.toMatchObject({ state: 'available', languageId: 'cpp' })

    await expect(service.openDocument(documentArgs({ content: 'int c;' }))).rejects.toThrow(
      'clangd may still be running'
    )
    expect(mocks.instances).toHaveLength(2)
    await service.disposeAll()
  })

  it('does not let the idle timer of a retired session evict its replacement', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int a;' }))
    const retired = mocks.instances[0]
    const closing = deferred<undefined>()
    retired.closeDocument.mockImplementationOnce(async (filePath: string) => {
      await closing.promise
      retired.documents.delete(filePath)
    })
    retired.changeDocument.mockImplementationOnce(async () => {
      retired.disposed = true
      throw new Error('server exited')
    })

    const close = service.closeDocument(documentArgs())
    await vi.advanceTimersByTimeAsync(0)
    await expect(service.changeDocument(documentArgs({ content: 'int b;' }))).rejects.toThrow(
      'server exited'
    )
    await service.openDocument(documentArgs({ filePath: '/repo/other.c', content: 'int o;' }))
    closing.resolve(undefined)
    await close
    await vi.advanceTimersByTimeAsync(60_000)

    expect(service.getStats().activeSessions).toBe(1)
    await service.hover(requestArgs({ filePath: '/repo/other.c' }))
    expect(mocks.instances).toHaveLength(2)
    await service.disposeAll()
  })

  it('makes a concurrent request wait for a broken teardown before starting a replacement', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int a;' }))
    const crashed = mocks.instances[0]
    crashed.changeDocument.mockImplementationOnce(async () => {
      crashed.disposed = true
      throw new Error('server exited')
    })
    const teardown = deferred<'unverified'>()
    crashed.dispose.mockImplementationOnce(() => teardown.promise)

    const change = service.changeDocument(documentArgs({ content: 'int b;' })).catch((e) => e)
    await vi.advanceTimersByTimeAsync(0)
    const concurrent = service.hover(requestArgs()).catch((e) => e)
    await vi.advanceTimersByTimeAsync(0)
    teardown.resolve('unverified')

    await expect(concurrent).resolves.toMatchObject({
      message: expect.stringContaining('may still be running')
    })
    await expect(change).resolves.toMatchObject({
      message: expect.stringContaining('may still be running')
    })
    expect(mocks.instances).toHaveLength(1)
    await service.disposeAll()
  })

  it('does not reopen a document whose last view closed while its server restarted', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int a;' }))
    const crashed = mocks.instances[0]
    crashed.changeDocument.mockImplementationOnce(async () => {
      crashed.disposed = true
      throw new Error('server exited')
    })
    const initializing = deferred<undefined>()
    mocks.setOnCreateSession((session) => {
      session.initialize.mockImplementationOnce(() => initializing.promise)
    })

    const change = service.changeDocument(documentArgs({ content: 'int b;' }))
    await vi.advanceTimersByTimeAsync(0)
    await service.closeDocument(documentArgs())
    initializing.resolve(undefined)
    await change

    expect(mocks.instances[1].changeDocument).not.toHaveBeenCalled()
    expect(mocks.instances[1].documents.size).toBe(0)
    await service.disposeAll()
  })

  it('retries a request with the latest tracked text instead of its older snapshot', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int v1;' }))
    const crashed = mocks.instances[0]
    const inFlight = deferred<LspHover | null>()
    crashed.hover.mockImplementationOnce(async () => {
      await inFlight.promise
      crashed.disposed = true
      throw new Error('server exited')
    })

    const hover = service.hover(requestArgs({ content: 'int v1;' }))
    await service.changeDocument(documentArgs({ content: 'int v2;' }))
    inFlight.resolve(null)
    await hover

    expect(mocks.instances[1].openDocument).toHaveBeenCalledWith('/repo/main.c', 'c', 'int v2;')
    expect(mocks.instances[1].hover).toHaveBeenCalledWith(
      '/repo/main.c',
      { line: 0, character: 4 },
      undefined
    )
    await service.disposeAll()
  })

  it('refuses to start a language server outside an authorized workspace root', async () => {
    const service = new LspService()
    service.setWorkspaceRootAuthorizer(async (worktreePath) => {
      if (worktreePath !== '/repo') {
        throw new Error('Access denied')
      }
    })

    await expect(
      service.openDocument(documentArgs({ worktreePath: '/elsewhere', filePath: '/elsewhere/a.c' }))
    ).rejects.toThrow('Access denied')
    expect(mocks.instances).toHaveLength(0)

    await service.openDocument(documentArgs())
    expect(mocks.instances).toHaveLength(1)
    await service.disposeAll()
  })

  it('delays shutdown after the last local document closes until every document is closed', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs())
    const session = mocks.instances[0]

    await service.closeDocument(documentArgs())

    expect(session.dispose).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(59_999)
    expect(session.dispose).not.toHaveBeenCalled()

    await service.openDocument(documentArgs({ filePath: '/repo/other.c', content: 'int other;' }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(session.dispose).not.toHaveBeenCalled()

    await service.closeDocument(documentArgs({ filePath: '/repo/other.c' }))
    await vi.advanceTimersByTimeAsync(60_000)

    expect(session.dispose).toHaveBeenCalledTimes(1)
  })

  it('dedupes concurrent local session creation for the same key', async () => {
    const discovery = deferred<{
      ok: true
      command: { command: string; args: string[] }
    }>()
    mocks.resolveLanguageServerCommandMock.mockReturnValue(discovery.promise)
    const service = new LspService()

    const firstOpen = service.openDocument(documentArgs({ filePath: '/repo/a.c' }))
    const secondOpen = service.openDocument(documentArgs({ filePath: '/repo/b.c' }))
    await Promise.resolve()
    expect(mocks.resolveLanguageServerCommandMock).toHaveBeenCalledTimes(1)

    discovery.resolve({ ok: true, command: { command: '/usr/bin/clangd', args: [] } })
    await Promise.all([firstOpen, secondOpen])

    expect(mocks.instances).toHaveLength(1)
    expect(mocks.instances[0].documents).toEqual(new Set(['/repo/a.c', '/repo/b.c']))
  })

  it('reopens tracked documents when recovering a lost local session', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int before;' }))
    await service.changeDocument(documentArgs({ content: 'int after;' }))
    const crashed = mocks.instances[0]
    crashed.completion.mockImplementationOnce(async () => {
      crashed.disposed = true
      throw new Error('server exited')
    })

    await expect(service.completion(requestArgs())).resolves.toBeNull()

    expect(mocks.instances).toHaveLength(2)
    expect(mocks.instances[1].openDocument).toHaveBeenCalledWith('/repo/main.c', 'c', 'int after;')
    expect(mocks.instances[1].completion).toHaveBeenCalledWith(
      '/repo/main.c',
      { line: 0, character: 4 },
      undefined
    )
  })

  it('recreates a local session when edits arrive after a server crash', async () => {
    const send = vi.fn()
    mocks.getAllWindowsMock.mockReturnValue([
      {
        isDestroyed: () => false,
        webContents: { send }
      }
    ])
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int before;' }))
    const crashed = mocks.instances[0]
    crashed.changeDocument.mockImplementationOnce(async () => {
      crashed.disposed = true
      throw new Error('server exited')
    })

    await service.changeDocument(documentArgs({ content: 'int after;' }))

    expect(mocks.instances).toHaveLength(2)
    expect(mocks.instances[1].openDocument).toHaveBeenCalledWith('/repo/main.c', 'c', 'int after;')
    expect(mocks.instances[1].changeDocument).toHaveBeenCalledWith('/repo/main.c', 'int after;')
    expect(send).toHaveBeenCalledWith(
      'lsp:diagnostics',
      expect.objectContaining({
        filePath: '/repo/main.c',
        diagnostics: []
      })
    )
  })

  it('keeps the language server alive on request timeouts and JSON-RPC errors', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int main(void) {}' }))
    const live = mocks.instances[0]
    live.hover
      .mockRejectedValueOnce(new Error('LSP request timed out: textDocument/hover'))
      .mockResolvedValueOnce({ contents: 'alive-hover' })
    live.definition.mockRejectedValueOnce(new Error('ContentModified')).mockResolvedValueOnce([
      {
        uri: 'file:///repo/main.c',
        range: { start: { line: 0, character: 4 }, end: { line: 0, character: 8 } }
      }
    ])

    await expect(service.hover(requestArgs())).rejects.toThrow(
      'LSP request timed out: textDocument/hover'
    )
    await expect(service.definition(requestArgs())).rejects.toThrow('ContentModified')

    expect(live.disposed).toBe(false)
    expect(mocks.instances).toHaveLength(1)
    expect(service.getStats().activeSessions).toBe(1)

    await expect(service.hover(requestArgs())).resolves.toEqual({ contents: 'alive-hover' })
    await expect(service.definition(requestArgs())).resolves.toHaveLength(1)
    expect(mocks.instances).toHaveLength(1)
    await service.disposeAll()
  })

  it('keeps a local LSP document open until all views close it', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ content: 'int first;', documentId: 'doc-1' }))
    await service.openDocument(documentArgs({ content: 'int second;', documentId: 'doc-2' }))
    const session = mocks.instances[0]

    await service.closeDocument(documentArgs({ documentId: 'doc-1' }))

    expect(session.closeDocument).not.toHaveBeenCalled()

    await service.closeDocument(documentArgs({ documentId: 'doc-2' }))

    expect(session.closeDocument).toHaveBeenCalledTimes(1)
  })

  it('does not spawn a local session after shutdown while creation is pending', async () => {
    const discovery = deferred<{
      ok: true
      command: { command: string; args: string[] }
    }>()
    mocks.resolveLanguageServerCommandMock.mockReturnValue(discovery.promise)
    const service = new LspService()

    const open = service.openDocument(documentArgs())
    await Promise.resolve()
    let shutdownSettled = false
    const shutdown = service.disposeAll().then(() => {
      shutdownSettled = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(shutdownSettled).toBe(false)
    discovery.resolve({ ok: true, command: { command: '/usr/bin/clangd', args: [] } })
    await shutdown

    await expect(open).rejects.toThrow('LSP service is shutting down')
    expect(mocks.instances).toHaveLength(0)
  })

  it('awaits every active session teardown during disposeAll even if one rejects', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs({ worktreePath: '/repo-a', filePath: '/repo-a/a.c' }))
    await service.openDocument(documentArgs({ worktreePath: '/repo-b', filePath: '/repo-b/b.c' }))
    const [first, second] = mocks.instances
    const secondDone = deferred<void>()
    first.dispose.mockRejectedValueOnce(new Error('kill failed'))
    second.dispose.mockImplementationOnce(async () => {
      await secondDone.promise
      second.disposed = true
    })

    let settled = false
    const disposing = service.disposeAll().then(() => {
      settled = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    secondDone.resolve(undefined)
    await disposing
    expect(settled).toBe(true)
    expect(second.disposed).toBe(true)
    expect(service.getStats().activeSessions).toBe(0)
  })

  it('diagnoses jdtls Java version mismatch from configuration log, suppresses respawn during cooldown, and recovers on retryServer', async () => {
    vi.setSystemTime(10_000)
    const tempDir = mkdtempSync(join(tmpdir(), 'orca-jdtls-log-'))
    try {
      const configDir = join(tempDir, 'configuration')
      mkdirSync(configDir, { recursive: true })
      const logPath = join(configDir, '1795949246709.log')
      writeFileSync(
        logPath,
        [
          '!SESSION 2026-11-29 07:47:26.578 -----------------------------------------------',
          'eclipse.buildId=unknown',
          'java.version=21.0.12.1',
          '  Unresolved requirement: Require-Capability: osgi.ee; filter:="(&(osgi.ee=JavaSE)(version=25))"'
        ].join('\n'),
        'utf-8'
      )

      const publishedFailures: unknown[] = []
      mocks.getAllWindowsMock.mockReturnValue([
        {
          isDestroyed: () => false,
          webContents: {
            send: vi.fn((channel: string, payload: unknown) => {
              if (channel === 'lsp:startupFailure') {
                publishedFailures.push(payload)
              }
            })
          }
        }
      ])
      mocks.resolveLanguageServerCommandMock.mockResolvedValue({
        ok: true,
        command: {
          command: '/usr/local/bin/jdtls',
          args: [],
          diagnoseStartupFailure: diagnoseJdtlsStartupFailure
        }
      })

      let failNext = true
      mocks.setOnCreateSession((session) => {
        if (!failNext) {
          return
        }
        failNext = false
        session.initialize.mockImplementationOnce(async () => {
          session.disposed = true
          throw new LspTransportExitError({
            command: '/usr/local/bin/jdtls',
            exitCode: 13,
            signal: null,
            stdoutOutput: `An error has occurred. See the log file\n${logPath}.`,
            lastStderrLine: null
          })
        })
      })

      const service = new LspService()
      const expectedReason =
        'jdtls requires Java 25+, but is running on Java 21.0.12.1 (set JAVA_HOME)'

      await expect(
        service.openDocument(documentArgs({ languageId: 'java', filePath: '/repo/Main.java' }))
      ).rejects.toThrow(expectedReason)

      await expect(
        service.getStatus({ worktreePath: '/repo', languageId: 'java' })
      ).resolves.toEqual({
        state: 'unavailable',
        languageId: 'java',
        command: '/usr/local/bin/jdtls',
        reason: expectedReason
      })
      expect(publishedFailures).toEqual([
        {
          worktreePath: '/repo',
          languageId: 'java',
          reason: expectedReason,
          failedAt: 10_000,
          connectionId: undefined,
          runtimeEnvironmentId: undefined
        }
      ])

      // Repeated requests during cooldown must not respawn the server or re-publish the failure.
      await expect(
        service.hover(requestArgs({ languageId: 'java', filePath: '/repo/Main.java' }))
      ).rejects.toThrow(expectedReason)
      expect(mocks.instances).toHaveLength(1)
      expect(publishedFailures).toHaveLength(1)

      // Another worktree stays independent.
      await expect(
        service.getStatus({ worktreePath: '/other-repo', languageId: 'java' })
      ).resolves.toMatchObject({ state: 'available', languageId: 'java' })

      // Explicit retry clears the failure before cooldown expiry.
      await service.retryServer({ worktreePath: '/repo', languageId: 'java' })
      await expect(
        service.openDocument(documentArgs({ languageId: 'java', filePath: '/repo/Main.java' }))
      ).resolves.toEqual({ state: 'available', languageId: 'java' })
      expect(mocks.instances).toHaveLength(2)

      // Cooldown expiry also clears a startup failure automatically.
      await service.closeDocument(documentArgs({ languageId: 'java', filePath: '/repo/Main.java' }))
      await vi.advanceTimersByTimeAsync(60_000)
      failNext = true
      vi.setSystemTime(100_000)
      await expect(
        service.openDocument(documentArgs({ languageId: 'java', filePath: '/repo/Main.java' }))
      ).rejects.toThrow(expectedReason)
      vi.setSystemTime(100_000 + STARTUP_FAILURE_COOLDOWN_MS)
      await expect(
        service.getStatus({ worktreePath: '/repo', languageId: 'java' })
      ).resolves.toMatchObject({ state: 'available', languageId: 'java' })

      await service.disposeAll()
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('diagnoses Windows jdtls.bat exit code 0 with pause noise, strips pause in fallbacks, and uses the registry server name', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'orca-jdtls-win-'))
    try {
      const configDir = join(tempDir, 'jdtls 1.63.0', 'configuration')
      mkdirSync(configDir, { recursive: true })
      const logPath = join(configDir, '1795971976595.log')
      writeFileSync(
        logPath,
        [
          '!SESSION 2026-11-29 09:00:00.000 -----------------------------------------------',
          'eclipse.buildId=unknown',
          'java.version=21.0.13.1',
          '  Unresolved requirement: Require-Capability: osgi.ee; filter:="(&(osgi.ee=JavaSE)(version=25))"'
        ].join('\r\n'),
        'utf-8'
      )

      // Exit code 0 (masked by Windows jdtls.bat `pause`) still diagnoses the Java version mismatch.
      await expect(
        diagnoseJdtlsStartupFailure({
          command: 'C:\\orca-test\\tools\\jdtls-1.63.0\\bin\\jdtls.BAT',
          exitCode: 0,
          signal: null,
          stdoutOutput: `An error has occurred. See the log file\r\n${logPath}.\r\nPress any key to continue . . . `,
          lastStderrLine: null
        })
      ).resolves.toBe('jdtls requires Java 25+, but is running on Java 21.0.13.1 (set JAVA_HOME)')

      // When no log file can be read, fallback uses the registry server name and strips Windows pause noise.
      const tracker = new LspStartupFailureTracker()
      const missingWinOutput =
        'An error has occurred. See the log file\r\nC:\\orca-test\\tools\\jdtls-1.63.0\\configuration\\1795971976595.log.\r\nPress any key to continue . . . '
      const fallback = await tracker.recordFromError(
        {
          name: 'jdtls',
          command: 'C:\\orca-test\\tools\\jdtls-1.63.0\\bin\\jdtls.BAT',
          diagnoseStartupFailure: diagnoseJdtlsStartupFailure
        },
        '/repo',
        new LspTransportExitError({
          command: 'C:\\orca-test\\tools\\jdtls-1.63.0\\bin\\jdtls.BAT',
          exitCode: 0,
          signal: null,
          stdoutOutput: missingWinOutput,
          lastStderrLine: null
        }),
        10_000
      )
      expect(fallback.reason).toBe(
        'jdtls exited during startup (code 0): An error has occurred. See the log file C:\\orca-test\\tools\\jdtls-1.63.0\\configuration\\1795971976595.log.'
      )

      // If stdout contains only Windows pause noise, fall back to stderr.
      const stderrFallback = await tracker.recordFromError(
        {
          name: 'jdtls',
          command: 'C:\\orca-test\\tools\\jdtls-1.63.0\\bin\\jdtls.BAT'
        },
        '/repo-stderr',
        new LspTransportExitError({
          command: 'C:\\orca-test\\tools\\jdtls-1.63.0\\bin\\jdtls.BAT',
          exitCode: 0,
          signal: null,
          stdoutOutput: 'Press any key to continue . . . ',
          lastStderrLine: 'Error: Unable to access jarfile org.eclipse.equinox.launcher.jar'
        }),
        10_000
      )
      expect(stderrFallback.reason).toBe(
        'jdtls exited during startup (code 0): Error: Unable to access jarfile org.eclipse.equinox.launcher.jar'
      )
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('waits for an in-flight idle disposal before spawning a replacement session', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs())
    const first = mocks.instances[0]
    const disposeDeferred = deferred<void>()
    first.dispose.mockImplementationOnce(async () => {
      await disposeDeferred.promise
      first.disposed = true
    })

    await service.closeDocument(documentArgs())
    await vi.advanceTimersByTimeAsync(60_000)

    const reopen = service.openDocument(documentArgs())
    await Promise.resolve()
    await Promise.resolve()
    expect(mocks.instances).toHaveLength(1)

    disposeDeferred.resolve(undefined)
    await expect(reopen).resolves.toEqual({ state: 'available', languageId: 'c' })
    expect(mocks.instances).toHaveLength(2)
    await service.disposeAll()
  })

  it('disposeAll interrupts initializing sessions and waits for in-flight idle disposals', async () => {
    const service = new LspService()
    await service.openDocument(documentArgs())
    const idleSession = mocks.instances[0]
    const idleDisposal = deferred<void>()
    idleSession.dispose.mockImplementationOnce(async () => {
      await idleDisposal.promise
      idleSession.disposed = true
    })
    await service.closeDocument(documentArgs())
    await vi.advanceTimersByTimeAsync(60_000)

    // This initialize only ends if disposal interrupts it, like a server stuck during startup.
    const initialize = deferred<void>()
    mocks.setOnCreateSession((session) => {
      session.initialize.mockImplementationOnce(async () => {
        await initialize.promise
      })
      session.dispose.mockImplementationOnce(async () => {
        session.disposed = true
        initialize.resolve(undefined)
      })
    })
    const pendingOpen = service
      .openDocument(documentArgs({ worktreePath: '/other-repo', filePath: '/other-repo/main.c' }))
      .catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)

    let shutdownSettled = false
    const shutdown = service.disposeAll().then(() => {
      shutdownSettled = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.instances[1]?.disposed).toBe(true)
    expect(shutdownSettled).toBe(false)

    idleDisposal.resolve(undefined)
    await shutdown
    expect(idleSession.disposed).toBe(true)
    await expect(pendingOpen).resolves.toBeInstanceOf(Error)
  })

  it('falls back without Lombok only when fallback succeeds, clears agent memory on retryServer, and ignores initialize timeout', async () => {
    const baseArgs = ['--jvm-arg=-Djava.import.generatesMetadataFilesAtProjectRoot=false']
    const lombokJar =
      '/home/user/.m2/repository/org/projectlombok/lombok/1.18.34/lombok-1.18.34.jar'
    const withAgentArgs = [...baseArgs, `--jvm-arg=-javaagent:${lombokJar}`]
    const serverArgsOf = (session: { options: { server?: unknown } }): string[] => {
      const server = session.options.server
      return server && typeof server === 'object' && 'args' in server && Array.isArray(server.args)
        ? server.args.filter((value): value is string => typeof value === 'string')
        : []
    }
    mocks.resolveLanguageServerCommandMock.mockResolvedValue({
      ok: true,
      command: { command: '/usr/local/bin/jdtls', args: baseArgs }
    })
    mocks.resolveJavaLombokAgentMock.mockResolvedValue({
      detected: true,
      jarPath: lombokJar,
      version: '1.18.34',
      rejectedJars: []
    })

    // 1. Only the agent-enabled startup fails: remember the jar across idle restart until retryServer clears it.
    let failAgentOnly = true
    const seenArgs: string[][] = []
    mocks.setOnCreateSession((session) => {
      const args = serverArgsOf(session)
      seenArgs.push(args)
      if (failAgentOnly && args.some((arg) => arg.includes('-javaagent:'))) {
        session.initialize.mockImplementationOnce(async () => {
          session.disposed = true
          throw new LspTransportExitError({
            command: '/usr/local/bin/jdtls',
            exitCode: 1,
            signal: null,
            lastStderrLine: 'Unsupported class file major version 69'
          })
        })
      }
    })

    const service = new LspService()
    const javaDoc = documentArgs({ languageId: 'java', filePath: '/repo/Main.java' })
    await expect(service.openDocument(javaDoc)).resolves.toEqual({
      state: 'available',
      languageId: 'java'
    })
    await service.closeDocument(javaDoc)
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(service.openDocument(javaDoc)).resolves.toEqual({
      state: 'available',
      languageId: 'java'
    })

    // Explicit retryServer clears failed-agent memory so a subsequent restart tries with Lombok again.
    failAgentOnly = false
    await service.closeDocument(javaDoc)
    await vi.advanceTimersByTimeAsync(60_000)
    await service.retryServer({ worktreePath: '/repo', languageId: 'java' })
    await expect(service.openDocument(javaDoc)).resolves.toEqual({
      state: 'available',
      languageId: 'java'
    })
    expect(seenArgs).toEqual([withAgentArgs, baseArgs, baseArgs, withAgentArgs])
    await service.disposeAll()

    // 2. Both startups fail (e.g. wrong JDK): do NOT blacklist the Lombok agent; later retry tries with Lombok again.
    const bothFailService = new LspService()
    let failAll = true
    const bothFailArgs: string[][] = []
    mocks.setOnCreateSession((session) => {
      bothFailArgs.push(serverArgsOf(session))
      if (failAll) {
        session.initialize.mockImplementationOnce(async () => {
          session.disposed = true
          throw new LspTransportExitError({
            command: '/usr/local/bin/jdtls',
            exitCode: 13,
            signal: null,
            lastStderrLine: 'jdtls requires Java 25+'
          })
        })
      }
    })
    await expect(bothFailService.openDocument(javaDoc)).rejects.toThrow('jdtls requires Java 25+')
    failAll = false
    await vi.advanceTimersByTimeAsync(STARTUP_FAILURE_COOLDOWN_MS)
    await expect(bothFailService.openDocument(javaDoc)).resolves.toEqual({
      state: 'available',
      languageId: 'java'
    })
    expect(bothFailArgs).toEqual([withAgentArgs, baseArgs, withAgentArgs])
    await bothFailService.disposeAll()

    // 3. An initialize timeout (process did not exit) must NOT silently drop the Lombok agent.
    const timeoutService = new LspService()
    const timeoutArgs: string[][] = []
    mocks.setOnCreateSession((session) => {
      timeoutArgs.push(serverArgsOf(session))
      session.initialize.mockRejectedValueOnce(new Error('LSP request timed out: initialize'))
    })

    await expect(
      timeoutService.openDocument(
        documentArgs({
          worktreePath: '/slow-repo',
          languageId: 'java',
          filePath: '/slow-repo/A.java'
        })
      )
    ).rejects.toThrow('LSP request timed out: initialize')
    expect(timeoutArgs).toEqual([withAgentArgs])
    await timeoutService.disposeAll()
  })

  it('never spawns a language server for SSH or runtime-environment documents', async () => {
    const service = new LspService()

    await expect(
      service.getStatus({ worktreePath: '/repo', languageId: 'c', connectionId: 'ssh-1' })
    ).resolves.toMatchObject({ state: 'unavailable' })
    await expect(service.openDocument(documentArgs({ connectionId: 'ssh-1' }))).rejects.toThrow(
      'Language servers run only for local workspaces'
    )
    await expect(
      service.definition(requestArgs({ runtimeEnvironmentId: 'env-1' }))
    ).rejects.toThrow('LSP is not available for runtime environments yet')

    expect(mocks.resolveLanguageServerCommandMock).not.toHaveBeenCalled()
    expect(mocks.instances).toHaveLength(0)
  })
})
