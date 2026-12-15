import { describe, expect, it, vi } from 'vitest'

const { invokeMock, onMock, removeListenerMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  onMock: vi.fn(),
  removeListenerMock: vi.fn()
}))

vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: invokeMock,
    on: onMock,
    removeListener: removeListenerMock
  }
}))

import { fsApi } from './fs-bridge'

describe('fs-bridge document watch isolation', () => {
  it('filters documentPath payloads by default and forwards them only when opted in', async () => {
    const listeners: ((event: unknown, payload: unknown) => void)[] = []
    onMock.mockReset().mockImplementation((_ch: string, fn: (e: unknown, p: unknown) => void) => {
      listeners.push(fn)
    })
    removeListenerMock.mockReset()
    invokeMock.mockReset().mockResolvedValue('watching')

    const workspaceOnly = vi.fn()
    const withDocs = vi.fn()
    const unsub1 = fsApi.onFsChanged(workspaceOnly)
    const unsub2 = fsApi.onFsChanged(withDocs, { includeDocumentWatches: true })

    const wsPayload = {
      worktreePath: '/repo',
      events: [{ kind: 'update', absolutePath: '/repo/a.md' }]
    }
    const docPayload = {
      worktreePath: '/outside',
      documentPath: '/outside/note.md',
      events: [{ kind: 'update', absolutePath: '/outside/note.md' }]
    }
    for (const listener of listeners) {
      listener({}, wsPayload)
      listener({}, docPayload)
    }

    expect(workspaceOnly).toHaveBeenCalledTimes(1)
    expect(workspaceOnly).toHaveBeenCalledWith(wsPayload)
    expect(withDocs).toHaveBeenCalledTimes(2)
    expect(withDocs).toHaveBeenLastCalledWith(docPayload)

    await fsApi.watchWorktree({
      worktreePath: '/outside',
      documentPath: '/outside/note.md',
      access: { kind: 'user-file' }
    })
    expect(invokeMock).toHaveBeenCalledWith('fs:watchWorktree', {
      worktreePath: '/outside',
      documentPath: '/outside/note.md',
      access: { kind: 'user-file' }
    })

    unsub1()
    unsub2()
    expect(removeListenerMock).toHaveBeenCalledTimes(2)
  })
})
