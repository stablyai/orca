import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  LspDocumentContext,
  LspHover,
  LspLocation,
  LspRequestContext
} from '../../shared/lsp-types'

const mocks = vi.hoisted(() => {
  const instances: MockLspProcessSession[] = []
  const resolveLanguageServerCommandMock = vi.fn()
  type MockBrowserWindow = {
    isDestroyed: () => boolean
    webContents: { send: ReturnType<typeof vi.fn> }
  }
  const getAllWindowsMock = vi.fn<() => MockBrowserWindow[]>(() => [])

  class MockLspProcessSession {
    readonly documents = new Set<string>()
    disposed = false
    readonly openDocument = vi.fn(async (filePath: string) => {
      this.documents.add(filePath)
    })
    readonly changeDocument = vi.fn(async (filePath: string) => {
      this.documents.add(filePath)
    })
    readonly closeDocument = vi.fn(async (filePath: string) => {
      this.documents.delete(filePath)
    })
    readonly dispose = vi.fn(async () => {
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

    constructor() {
      instances.push(this)
    }
  }

  return {
    instances,
    MockLspProcessSession,
    getAllWindowsMock,
    resolveLanguageServerCommandMock
  }
})

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: mocks.getAllWindowsMock
  }
}))

vi.mock('./language-server-registry', () => ({
  resolveLanguageServerCommand: mocks.resolveLanguageServerCommandMock
}))

vi.mock('./lsp-process-session', () => ({
  LspProcessSession: mocks.MockLspProcessSession
}))

import { LspService } from './lsp-service'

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
    mocks.getAllWindowsMock.mockReset()
    mocks.getAllWindowsMock.mockReturnValue([])
    mocks.resolveLanguageServerCommandMock.mockReset()
    mocks.resolveLanguageServerCommandMock.mockResolvedValue({
      ok: true,
      command: { command: '/usr/bin/clangd', args: [] }
    })
  })

  afterEach(() => {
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

  it('delays shutdown after the last local document closes and cancels it on quick return', async () => {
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
    await service.disposeAll()
    discovery.resolve({ ok: true, command: { command: '/usr/bin/clangd', args: [] } })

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
