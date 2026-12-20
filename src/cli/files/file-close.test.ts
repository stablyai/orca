import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionFileTab,
  RuntimeMobileSessionMarkdownTab
} from '../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { handleFileClose, matchClosableFileTabs } from './file-close'

function makeFileTab(
  overrides: Partial<RuntimeMobileSessionFileTab> & { id: string; relativePath: string }
): RuntimeMobileSessionFileTab {
  return {
    type: 'file',
    title: overrides.relativePath,
    filePath: `/repo/${overrides.relativePath}`,
    language: 'typescript',
    mode: 'edit',
    isDirty: false,
    isActive: false,
    ...overrides
  }
}

function makeMarkdownTab(
  overrides: Partial<RuntimeMobileSessionMarkdownTab> & { id: string; relativePath: string }
): RuntimeMobileSessionMarkdownTab {
  return {
    type: 'markdown',
    title: overrides.relativePath,
    filePath: `/repo/${overrides.relativePath}`,
    language: 'markdown',
    mode: 'markdown-preview',
    isDirty: false,
    isActive: false,
    sourceFileId: `src-${overrides.id}`,
    sourceFilePath: `/repo/${overrides.relativePath}`,
    sourceRelativePath: overrides.relativePath,
    documentVersion: '1',
    ...overrides
  }
}

function makeTabsEnvelope(
  worktree: string,
  tabs: RuntimeMobileSessionClientTab[]
): RuntimeRpcSuccess<RuntimeMobileSessionTabsResult> {
  return {
    ok: true,
    requestId: 'req-1',
    runtimeId: 'rt-1',
    result: {
      worktree,
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs
    }
  }
}

function makeContext(
  flags: Record<string, string | boolean>,
  callImpl: (method: string, params?: unknown) => Promise<RuntimeRpcSuccess<unknown>>,
  options?: { json?: boolean; cwd?: string }
): { ctx: HandlerContext; callSpy: ReturnType<typeof vi.spyOn> } {
  const client = new RuntimeClient('/tmp/orca-file-close-test', 60_000, null, null)
  const callSpy = vi
    .spyOn(client, 'call')
    .mockImplementation((method, params) => callImpl(method, params))
  return {
    ctx: {
      flags: new Map(Object.entries(flags)),
      client,
      cwd: options?.cwd ?? '/repo',
      json: options?.json ?? false
    },
    callSpy
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('matchClosableFileTabs', () => {
  it('matches file and markdown tabs by normalized path, case-insensitively only on Windows paths', () => {
    const posixTabs: RuntimeMobileSessionClientTab[] = [
      makeFileTab({ id: 'edit-1', relativePath: 'src/App.tsx', mode: 'edit' }),
      makeFileTab({
        id: 'diff-1',
        relativePath: 'src/App.tsx',
        mode: 'diff',
        diffSource: 'staged'
      }),
      makeFileTab({ id: 'other-case', relativePath: 'src/app.tsx', mode: 'edit' }),
      makeMarkdownTab({
        id: 'md-1',
        relativePath: 'docs/guide.md',
        sourceRelativePath: 'docs/guide.md'
      })
    ]
    expect(
      matchClosableFileTabs(posixTabs, 'src/App.tsx', { diffOnly: false, staged: false }).map(
        (t) => t.id
      )
    ).toEqual(['edit-1', 'diff-1'])
    expect(
      matchClosableFileTabs(posixTabs, 'docs/guide.md', { diffOnly: false, staged: false }).map(
        (t) => t.id
      )
    ).toEqual(['md-1'])
    expect(
      matchClosableFileTabs(posixTabs, 'docs/guide.md', { diffOnly: true, staged: false })
    ).toEqual([])

    const winTab = makeFileTab({
      id: 'win-1',
      relativePath: 'src\\App.tsx',
      filePath: 'C:\\repo\\src\\App.tsx',
      mode: 'edit'
    })
    expect(
      matchClosableFileTabs([winTab], 'src/app.tsx', { diffOnly: false, staged: false }).map(
        (t) => t.id
      )
    ).toEqual(['win-1'])
  })
})

describe('handleFileClose', () => {
  it('closes all matching tabs for a path and prints human output', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const tabs = [
      makeFileTab({ id: 'tab-edit', relativePath: 'src/App.tsx', mode: 'edit' }),
      makeFileTab({
        id: 'tab-diff',
        relativePath: 'src/App.tsx',
        mode: 'diff',
        diffSource: 'unstaged'
      })
    ]
    const { ctx, callSpy } = makeContext(
      { path: 'src/App.tsx', worktree: 'id:wt-1' },
      async (method) => {
        if (method === 'session.tabs.list') {
          return makeTabsEnvelope('id:wt-1', tabs)
        }
        if (method === 'session.tabs.close') {
          return { ok: true, requestId: 'req-2', runtimeId: 'rt-1', result: { closed: true } }
        }
        throw new Error(`unexpected ${method}`)
      }
    )

    await handleFileClose(ctx)

    expect(callSpy).toHaveBeenCalledWith('session.tabs.list', { worktree: 'id:wt-1' })
    expect(callSpy).toHaveBeenCalledWith('session.tabs.close', {
      worktree: 'id:wt-1',
      tabId: 'tab-edit',
      reason: 'user'
    })
    expect(callSpy).toHaveBeenCalledWith('session.tabs.close', {
      worktree: 'id:wt-1',
      tabId: 'tab-diff',
      reason: 'user'
    })
    expect(logSpy).toHaveBeenCalledWith('Closed src/App.tsx.')
  })

  it('closes only diff tabs with --diff and only staged diff tabs with --staged', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const tabs = [
      makeFileTab({ id: 'tab-edit', relativePath: 'src/App.tsx', mode: 'edit' }),
      makeFileTab({
        id: 'tab-unstaged',
        relativePath: 'src/App.tsx',
        mode: 'diff',
        diffSource: 'unstaged'
      }),
      makeFileTab({
        id: 'tab-staged',
        relativePath: 'src/App.tsx',
        mode: 'diff',
        diffSource: 'staged'
      })
    ]

    const { ctx: diffCtx, callSpy: diffSpy } = makeContext(
      { path: 'src/App.tsx', worktree: 'id:wt-1', diff: true },
      async (method) =>
        method === 'session.tabs.list'
          ? makeTabsEnvelope('id:wt-1', tabs)
          : { ok: true, requestId: 'req-2', runtimeId: 'rt-1', result: { closed: true } }
    )
    await handleFileClose(diffCtx)
    const diffCloseCalls = diffSpy.mock.calls.filter(([m]) => m === 'session.tabs.close')
    expect(diffCloseCalls.map(([, p]) => p)).toEqual([
      { worktree: 'id:wt-1', tabId: 'tab-unstaged', reason: 'user' },
      { worktree: 'id:wt-1', tabId: 'tab-staged', reason: 'user' }
    ])
    expect(logSpy).toHaveBeenCalledWith('Closed diff for src/App.tsx.')

    const { ctx: stagedCtx, callSpy: stagedSpy } = makeContext(
      { path: 'src/App.tsx', worktree: 'id:wt-1', staged: true },
      async (method) =>
        method === 'session.tabs.list'
          ? makeTabsEnvelope('id:wt-1', tabs)
          : { ok: true, requestId: 'req-3', runtimeId: 'rt-1', result: { closed: true } },
      { json: true }
    )
    await handleFileClose(stagedCtx)
    const stagedCloseCalls = stagedSpy.mock.calls.filter(([m]) => m === 'session.tabs.close')
    expect(stagedCloseCalls.map(([, p]) => p)).toEqual([
      { worktree: 'id:wt-1', tabId: 'tab-staged', reason: 'user' }
    ])
    const jsonOut = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(jsonOut.result).toEqual({
      worktree: 'id:wt-1',
      relativePath: 'src/App.tsx',
      mode: 'diff',
      staged: true,
      closed: true,
      closedCount: 1
    })
  })

  it('is idempotent and returns { closed: false, closedCount: 0 } when no tab matches', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { ctx, callSpy } = makeContext(
      { path: 'src/not-open.tsx', worktree: 'id:wt-1' },
      async (method) => {
        if (method === 'session.tabs.list') {
          return makeTabsEnvelope('id:wt-1', [])
        }
        throw new Error(`unexpected ${method}`)
      },
      { json: true }
    )

    await handleFileClose(ctx)
    expect(callSpy).toHaveBeenCalledTimes(1)
    const jsonOut = JSON.parse(String(logSpy.mock.calls[0]?.[0]))
    expect(jsonOut.result).toEqual({
      worktree: 'id:wt-1',
      relativePath: 'src/not-open.tsx',
      mode: 'any',
      closed: false,
      closedCount: 0
    })
  })

  it('refuses dirty or pinned tabs before closing any matched tab unless --force is passed', async () => {
    const tabs = [
      makeFileTab({ id: 'clean-diff', relativePath: 'src/App.tsx', mode: 'diff' }),
      makeFileTab({ id: 'dirty-edit', relativePath: 'src/App.tsx', mode: 'edit', isDirty: true })
    ]
    const { ctx: dirtyCtx, callSpy: dirtySpy } = makeContext(
      { path: 'src/App.tsx', worktree: 'id:wt-1' },
      async () => makeTabsEnvelope('id:wt-1', tabs)
    )
    await expect(handleFileClose(dirtyCtx)).rejects.toMatchObject({
      code: 'unsaved_changes'
    })
    expect(dirtySpy.mock.calls.filter(([m]) => m === 'session.tabs.close')).toHaveLength(0)

    const pinnedTabs = [
      makeFileTab({ id: 'unpinned-diff', relativePath: 'src/App.tsx', mode: 'diff' }),
      makeFileTab({ id: 'pinned-edit', relativePath: 'src/App.tsx', mode: 'edit', isPinned: true })
    ]
    const { ctx: pinnedCtx, callSpy: pinnedSpy } = makeContext(
      { path: 'src/App.tsx', worktree: 'id:wt-1' },
      async () => makeTabsEnvelope('id:wt-1', pinnedTabs)
    )
    await expect(handleFileClose(pinnedCtx)).rejects.toMatchObject({
      code: 'tab_pinned'
    })
    expect(pinnedSpy.mock.calls.filter(([m]) => m === 'session.tabs.close')).toHaveLength(0)

    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { ctx: forceCtx, callSpy: forceSpy } = makeContext(
      { path: 'src/App.tsx', worktree: 'id:wt-1', force: true },
      async (method) =>
        method === 'session.tabs.list'
          ? makeTabsEnvelope('id:wt-1', [
              makeFileTab({
                id: 'dirty-pinned',
                relativePath: 'src/App.tsx',
                mode: 'edit',
                isDirty: true,
                isPinned: true
              })
            ])
          : { ok: true, requestId: 'req-4', runtimeId: 'rt-1', result: { closed: true } }
    )
    await handleFileClose(forceCtx)
    expect(forceSpy).toHaveBeenCalledWith('session.tabs.close', {
      worktree: 'id:wt-1',
      tabId: 'dirty-pinned',
      reason: 'user',
      force: true
    })
  })

  it('throws file_close_refused when session.tabs.close reports refused', async () => {
    const { ctx } = makeContext({ path: 'src/App.tsx', worktree: 'id:wt-1' }, async (method) =>
      method === 'session.tabs.list'
        ? makeTabsEnvelope('id:wt-1', [
            makeFileTab({ id: 'tab-1', relativePath: 'src/App.tsx', mode: 'edit' })
          ])
        : {
            ok: true,
            requestId: 'req-5',
            runtimeId: 'rt-1',
            result: { closed: true, refused: true, refusalReason: 'stale-publication' }
          }
    )

    await expect(handleFileClose(ctx)).rejects.toMatchObject({
      code: 'file_close_refused'
    })
  })

  it('rejects paths escaping the worktree', async () => {
    const { ctx, callSpy } = makeContext(
      { path: '../../etc/passwd', worktree: 'id:wt-1' },
      async (method) => {
        if (method === 'worktree.show') {
          return {
            ok: true,
            requestId: 'req-6',
            runtimeId: 'rt-1',
            result: { worktree: { path: '/repo' } }
          }
        }
        throw new Error(`unexpected ${method}`)
      }
    )

    await expect(handleFileClose(ctx)).rejects.toBeInstanceOf(RuntimeClientError)
    await expect(handleFileClose(ctx)).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(callSpy.mock.calls.some(([m]) => m === 'session.tabs.list')).toBe(false)
  })

  it('matches markdown tabs by sourceRelativePath', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { ctx, callSpy } = makeContext(
      { path: 'docs/README.md', worktree: 'id:wt-1' },
      async (method) =>
        method === 'session.tabs.list'
          ? makeTabsEnvelope('id:wt-1', [
              makeMarkdownTab({
                id: 'md-preview-1',
                relativePath: 'preview:docs/README.md',
                sourceRelativePath: 'docs/README.md'
              })
            ])
          : { ok: true, requestId: 'req-7', runtimeId: 'rt-1', result: { closed: true } }
    )

    await handleFileClose(ctx)
    expect(callSpy).toHaveBeenCalledWith('session.tabs.close', {
      worktree: 'id:wt-1',
      tabId: 'md-preview-1',
      reason: 'user'
    })
    expect(logSpy).toHaveBeenCalledWith('Closed docs/README.md.')
  })
})
