import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LspDocumentContext } from '../../shared/lsp-types'

const mocks = vi.hoisted(() => {
  let onCreateSession: ((session: MockLspProcessSession) => void) | null = null
  class MockLspProcessSession {
    readonly options: Record<string, unknown>
    readonly documents = new Set<string>()
    disposed = false
    readonly initialize = vi.fn(async () => undefined)
    readonly openDocument = vi.fn(async (filePath: string) => {
      this.documents.add(filePath)
    })
    readonly closeDocument = vi.fn(async (filePath: string) => {
      this.documents.delete(filePath)
    })
    readonly dispose = vi.fn(async () => {
      this.disposed = true
    })
    readonly isDisposed = vi.fn(() => this.disposed)
    readonly getOpenDocumentCount = vi.fn(() => this.documents.size)

    constructor(options: Record<string, unknown> = {}) {
      this.options = options
      onCreateSession?.(this)
    }
  }
  return {
    setOnCreateSession: (handler: ((session: MockLspProcessSession) => void) | null) => {
      onCreateSession = handler
    },
    MockLspProcessSession,
    resolveLanguageServerCommandMock: vi.fn(),
    resolveJavaLombokAgentMock: vi.fn()
  }
})

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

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
import { LspTransportExitError, STARTUP_FAILURE_COOLDOWN_MS } from './lsp-startup-failure'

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

describe('LspService with a Lombok agent', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.setOnCreateSession(null)
    mocks.resolveLanguageServerCommandMock.mockReset()
    mocks.resolveJavaLombokAgentMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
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
})
