// #68892: a tab session.tabs lists no row for (a whole-commit diff from Git Graph, say) closes on the
// server's layout; session.tabs.close answers tab_not_found and the frames would draw it again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublishedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { EditorTabView } from '../../../../../shared/editor/views/editor-tab-view-types'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { serverLayoutApplyFor } from './server-layout-apply'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  notifyHostOfMirroredEditorClose,
  type MirroredEditorCloseState
} from '../../web-session-tabs-sync/closing/close-mirrored-editor-tab'

const { closeWebRuntimeSessionTab } = vi.hoisted(() => ({
  closeWebRuntimeSessionTab: vi.fn(async () => 'applied' as const)
}))
vi.mock('@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle', () => ({
  closeWebRuntimeSessionTab
}))

const WS = 'repo-1::/home/me/project'
// A WSL host's id holds a ':'; the owner suffix an open mints carries it encoded (wsl%3Aubuntu).
const WSL_ENVS = ['wsl:ubuntu', 'relayed-wsl:qa-win:wsl%3Aubuntu']

const commitDiffId = (env: string, encodeOwner = true) =>
  `${WS}::all-diffs::commit::0123abcd::owner::${encodeOwner ? encodeURIComponent(env) : env}`

function diffTab(id: string, view: EditorTabView | undefined): PublishedTab {
  return {
    id,
    kind: 'diff',
    entityId: id,
    executionHostId: 'local',
    createdAt: 1,
    customTitle: null,
    color: null,
    ...(view
      ? {
          editorView: {
            view,
            file: { filePath: '/home/me/project', relativePath: id, language: 'plaintext' }
          }
        }
      : {})
  }
}

const cleanups: (() => void)[] = []

const HELD_FILE = '/home/me/project/a.ts'

function serveLayout(
  env: string,
  tabs: PublishedTab[],
  browserTabs: {
    id: string
    pageIds?: string[]
    clientHost?: { browserHostClientId: string; desktopOnly?: true; savedAt: number }
  }[] = []
): void {
  cleanups.push(
    provideServerLayoutApplyRoutes(env, (worktreeId) =>
      worktreeId === WS
        ? {
            environmentId: env,
            serverTabId: (id) => (tabs.some((tab) => tab.id === id) ? id : null),
            desktopTabId: (id) => id,
            redraw: () => {},
            serverLayout: () => ({
              worktreeId: WS,
              groups: [{ id: 'g-1', tabIds: tabs.map((tab) => tab.id) }],
              tabs,
              editorFiles: [{ filePath: HELD_FILE, relativePath: 'a.ts', language: 'typescript' }],
              browserTabs: browserTabs.map((tab) => ({
                id: tab.id,
                createdAt: 1,
                ...(tab.pageIds ? { pageIds: tab.pageIds } : {}),
                ...(tab.clientHost ? { clientHost: tab.clientHost } : {})
              }))
            })
          }
        : null
    )
  )
}

const close = (tabId: string): { type: 'closeTabs'; tabIds: [string] } => ({
  type: 'closeTabs',
  tabIds: [tabId]
})

beforeEach(() => {
  closeWebRuntimeSessionTab.mockClear()
})

afterEach(() => {
  for (const stop of cleanups.splice(0)) {
    stop()
  }
  for (const env of WSL_ENVS) {
    setFrameDrawnServerWorkspaces(env, new Set())
  }
})

describe.each(WSL_ENVS)('closing a rowless server tab on %s', (env) => {
  it.each([true, false])(
    'sends a whole-commit diff close to the server layout (owner suffix encoded: %s)',
    (encodeOwner) => {
      const id = commitDiffId(env, encodeOwner)
      serveLayout(env, [diffTab(id, { mode: 'diff', diffSource: 'combined-commit' })])
      expect(serverLayoutApplyFor(env, WS, close(id))).toMatchObject({
        route: { environmentId: env },
        command: { type: 'closeTabs', tabIds: [id] }
      })
    }
  )

  it('sends the other combined diffs and the virtual views the same way', () => {
    const owner = `::owner::${encodeURIComponent(env)}`
    const tabs = [
      diffTab(`${WS}::all-diffs::uncommitted${owner}`, {
        mode: 'diff',
        diffSource: 'combined-uncommitted'
      }),
      diffTab(`${WS}::all-diffs::uncommitted-all${owner}`, {
        mode: 'diff',
        diffSource: 'combined-all'
      }),
      diffTab(`${WS}::all-diffs::branch::main::v1${owner}`, {
        mode: 'diff',
        diffSource: 'combined-branch'
      }),
      { ...diffTab(`conflict-review${owner}`, undefined), kind: 'conflict-review' as const },
      { ...diffTab('git-graph', undefined), kind: 'git-graph' as const }
    ]
    serveLayout(env, tabs)
    for (const tab of tabs) {
      expect(serverLayoutApplyFor(env, WS, close(tab.id))?.command, tab.id).toEqual(close(tab.id))
    }
  })

  it('keeps single-file diffs, editors and tabs the frames do not hold on session.tabs.close', () => {
    const unstaged = `editor-diff:${encodeURIComponent(WS)}:${encodeURIComponent(env)}:unstaged:a.ts`
    serveLayout(env, [
      diffTab(unstaged, { mode: 'diff', diffSource: 'unstaged' }),
      { ...diffTab('editor-1', undefined), kind: 'editor', entityId: HELD_FILE }
    ])
    expect(serverLayoutApplyFor(env, WS, close(unstaged))).toBeNull()
    expect(serverLayoutApplyFor(env, WS, close('editor-1'))).toBeNull()
    expect(serverLayoutApplyFor(env, WS, close(commitDiffId(env)))).toBeNull()
  })

  it('routes a server-held desktopOnly browser tab close to the server layout even without local pages (#70846)', () => {
    const desktopOnlyTab: PublishedTab = {
      id: 'tab-desktop-only',
      kind: 'browser',
      entityId: 'browser-desktop-only',
      executionHostId: 'local',
      createdAt: 1,
      customTitle: null,
      color: null
    }
    const serverBrowserTab: PublishedTab = {
      id: 'tab-server-browser',
      kind: 'browser',
      entityId: 'browser-server',
      executionHostId: 'local',
      createdAt: 1,
      customTitle: null,
      color: null
    }
    serveLayout(
      env,
      [desktopOnlyTab, serverBrowserTab],
      [
        {
          id: 'browser-desktop-only',
          pageIds: ['page-old'],
          clientHost: { browserHostClientId: 'old-host', desktopOnly: true, savedAt: 1 }
        },
        { id: 'browser-server', pageIds: ['page-server'] }
      ]
    )
    expect(serverLayoutApplyFor(env, WS, close('tab-desktop-only'))?.command).toEqual(
      close('tab-desktop-only')
    )
    expect(serverLayoutApplyFor(env, WS, close('tab-server-browser'))).toBeNull()
  })

  it('does not also ask session.tabs to close it, whose tab_not_found redraws the tab', async () => {
    const id = commitDiffId(env)
    const unstaged = `editor-diff:${encodeURIComponent(WS)}:${encodeURIComponent(env)}:unstaged:a.ts`
    serveLayout(env, [
      diffTab(id, { mode: 'diff', diffSource: 'combined-commit' }),
      diffTab(unstaged, { mode: 'diff', diffSource: 'unstaged' })
    ])
    setFrameDrawnServerWorkspaces(env, new Set([WS]))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial store fixture; notifyHostOfMirroredEditorClose reads only these fields once the file names its owner.
    const state = {
      openFiles: [
        [id, 'combined-commit'],
        [unstaged, 'unstaged']
      ].map(([fileId, diffSource]) => ({
        id: fileId,
        worktreeId: WS,
        runtimeEnvironmentId: env,
        mode: 'diff',
        diffSource
      })),
      unifiedTabsByWorktree: {
        [WS]: [id, unstaged].map((tabId) => ({ id: tabId, entityId: tabId, contentType: 'diff' }))
      }
    } as unknown as MirroredEditorCloseState

    expect(notifyHostOfMirroredEditorClose(state, WS, id)).toBe(false)
    expect(notifyHostOfMirroredEditorClose(state, WS, unstaged)).toBe(true)
    // The unstaged close was asked last, so once it is sent any earlier one was too.
    await vi.waitFor(() =>
      expect(closeWebRuntimeSessionTab).toHaveBeenCalledWith(
        expect.objectContaining({ tabId: unstaged, environmentId: env })
      )
    )
    expect(closeWebRuntimeSessionTab).toHaveBeenCalledTimes(1)
  })

  // A plain editor's file is not in diff mode, which isRowlessDiffView reads as rowless; only the
  // tab's 'diff' kind keeps that check off editor tabs, whose session row must still be closed.
  it('still asks session.tabs to close a plain editor tab of a held file', async () => {
    setFrameDrawnServerWorkspaces(env, new Set([WS]))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial store fixture; notifyHostOfMirroredEditorClose reads only these fields once the file names its owner.
    const state = {
      openFiles: [{ id: HELD_FILE, worktreeId: WS, runtimeEnvironmentId: env, mode: 'edit' }],
      unifiedTabsByWorktree: {
        [WS]: [{ id: 'editor-1', entityId: HELD_FILE, contentType: 'editor' }]
      }
    } as unknown as MirroredEditorCloseState

    expect(notifyHostOfMirroredEditorClose(state, WS, HELD_FILE)).toBe(true)
    await vi.waitFor(() =>
      expect(closeWebRuntimeSessionTab).toHaveBeenCalledWith(
        expect.objectContaining({ tabId: 'editor-1', environmentId: env })
      )
    )
    expect(closeWebRuntimeSessionTab).toHaveBeenCalledTimes(1)
  })
})
