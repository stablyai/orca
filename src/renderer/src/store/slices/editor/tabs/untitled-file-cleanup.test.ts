import { describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../../index'
import * as layoutOwner from '../../../../../../shared/workspace-layout/layout-owner-switch'
import * as layoutCommands from '@/runtime/workspace-layout/commands/layout-apply-send'
import { LOCAL_LAYOUT_APPLY_ORIGIN } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { editorTabsRetirement } from './editor-tab-retirement'
import { isWebSessionCloseIntentPending } from '@/runtime/web-session-tabs-sync/closing/web-session-close-intent'
import { toHostSessionTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { makeTabGroup, makeUnifiedTab } from '../../tabs/tab-group.test-fixture'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import type { OpenFile } from '../types/open-file'

const worktreeId = 'wt-1'
const note: OpenFile = {
  id: 'untitled',
  worktreeId,
  filePath: '/repo/untitled.md',
  relativePath: 'untitled.md',
  language: 'markdown',
  mode: 'edit',
  isUntitled: true,
  isDirty: false
}

function storeWithNote() {
  const store = createEditorTabsStore()
  store.setState({
    openFiles: [note],
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({
          id: 'note-tab',
          entityId: note.id,
          contentType: 'editor',
          worktreeId,
          groupId: 'group'
        })
      ]
    }
  })
  return store
}

describe('closing a file-backed untitled note', () => {
  it.each(['file', 'all', 'tab'])('keeps the note reopenable through %s close', (mode) => {
    const store = storeWithNote()
    if (mode === 'tab') {
      store.getState().closeUnifiedTab('note-tab')
    } else if (mode === 'all') {
      store.getState().closeAllFiles()
    } else {
      store.getState().closeFile(note.id)
    }
    const closed = store.getState()
    expect(closed.openFiles).toEqual([])
    expect(closed.recentlyClosedEditorTabsByWorktree[worktreeId]).toMatchObject([
      { reopenId: note.id, filePath: note.filePath }
    ])
    expect(closed.recentlyClosedTabKindsByWorktree[worktreeId]).toEqual(['editor'])
    expect(closed.reopenClosedEditorTab(worktreeId)).toBe(true)
    expect(store.getState().openFiles).toContainEqual(
      expect.objectContaining({ filePath: note.filePath })
    )
  })

  it.each(['window', 'main'])(
    'keeps mixed history and original editor positions when %s closes the browser',
    async (owner) => {
      const workspace = 'mixed-untitled-close'
      const types = ['editor', 'terminal', 'browser', 'editor'] as const
      const ids = ['note-a', 'terminal-t', 'browser-c', 'note-b']
      const tabs = ids.map((id, i) =>
        makeUnifiedTab({ id, worktreeId: workspace, groupId: 'group', contentType: types[i] })
      )
      const before = useAppStore.getState()
      let applyBrowserFrame: (() => void) | undefined
      vi.stubGlobal('window', {})
      try {
        useAppStore.setState({
          openFiles: [ids[0], ids[3]].map((id) => ({
            ...note,
            id,
            filePath: `/repo/${id}`,
            worktreeId: workspace
          })),
          unifiedTabsByWorktree: { [workspace]: tabs },
          groupsByWorktree: {
            [workspace]: [makeTabGroup({ id: 'group', worktreeId: workspace, tabOrder: ids })]
          },
          tabsByWorktree: {
            [workspace]: [
              {
                id: ids[1],
                worktreeId: workspace,
                ptyId: null,
                title: 'Terminal',
                customTitle: null,
                color: null,
                sortOrder: 0,
                createdAt: 0
              }
            ]
          },
          browserTabsByWorktree: {
            [workspace]: [
              {
                id: ids[2],
                worktreeId: workspace,
                title: 'Browser',
                url: 'about:blank',
                loading: false,
                loadError: null,
                canGoBack: false,
                canGoForward: false,
                createdAt: 0,
                faviconUrl: null
              }
            ]
          }
        })
        if (owner === 'main') {
          vi.spyOn(layoutOwner, 'ORCA_LAYOUT_OWNER_IS_MAIN', 'get').mockReturnValue(true)
          vi.spyOn(layoutCommands, 'sendLayoutApply').mockImplementation(
            (_state, _workspace, command, handlers) => {
              if (command.type !== 'closeTabs' || command.tabIds[0] !== ids[2]) {
                return false
              }
              applyBrowserFrame = () => {
                useAppStore.setState((state) => ({
                  unifiedTabsByWorktree: {
                    [workspace]: state.unifiedTabsByWorktree[workspace].filter(
                      (tab) => tab.id !== ids[2]
                    )
                  },
                  browserTabsByWorktree: { [workspace]: [] }
                }))
                handlers.apply({ closed: [ids[2]] }, LOCAL_LAYOUT_APPLY_ORIGIN)
              }
              return true
            }
          )
        }
        useAppStore.getState().closeUnifiedTabs(ids)
        if (owner === 'main') {
          expect(useAppStore.getState().recentlyClosedTabKindsByWorktree[workspace]).toEqual([
            'terminal',
            'editor'
          ])
          expect(applyBrowserFrame).toBeDefined()
          applyBrowserFrame?.()
          await Promise.resolve()
        }
        const closed = useAppStore.getState()
        expect(closed.recentlyClosedTabKindsByWorktree[workspace]).toEqual([
          'editor',
          'browser',
          'terminal',
          'editor'
        ])
        expect(closed.recentlyClosedEditorTabsByWorktree[workspace]).toMatchObject([
          { reopenId: 'note-b', position: { groupIndex: 3 } },
          { reopenId: 'note-a', position: { groupIndex: 0 } }
        ])
      } finally {
        useAppStore.setState(
          {
            ...before,
            remoteBrowserPageHandlesByPageId:
              useAppStore.getState().remoteBrowserPageHandlesByPageId
          },
          true
        )
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
      }
    }
  )

  it('waits for an owner refusal before advancing and leaves the rejected editor out of history', async () => {
    const store = storeWithNote()
    const { closeUnifiedTab } = store.getState()
    let refuse: (() => void) | undefined
    let passed = false
    store.setState({
      closeUnifiedTab: (id, options) => {
        if (id !== 'note-tab') {
          return closeUnifiedTab(id, options)
        }
        const settle = beginPendingTab(id, worktreeId, note.id, { kind: 'close' })
        refuse = () => settle(null)
        return { closedTabId: id, wasLastTab: false, worktreeId }
      }
    })
    store.getState().closeUnifiedTabs(['note-tab', 'next'], {
      closeNonEditor: () => {
        passed = true
      },
      settled: () => {}
    })
    expect(passed).toBe(false)
    expect(refuse).toBeDefined()
    refuse?.()
    await Promise.resolve()
    expect(passed).toBe(true)
    expect(store.getState().openFiles).toEqual([note])
    expect(store.getState().recentlyClosedEditorTabsByWorktree).toEqual({})
  })

  it('honors history suppression on a single close', () => {
    const store = storeWithNote()
    store.getState().closeFile(note.id, { captureRecentlyClosed: false })
    const closed = store.getState()
    expect(closed.openFiles).toEqual([])
    expect(closed.recentlyClosedEditorTabsByWorktree).toEqual({})
  })
})

describe('bulk close host retirement', () => {
  it('reads a file edited while an earlier segment waited as dirty', () => {
    const store = storeWithNote()
    const mirrored: OpenFile = {
      ...note,
      id: 'mirrored',
      filePath: '/repo/mirrored.md',
      runtimeEnvironmentId: 'env-1',
      mirroredFromRuntimeSession: true
    }
    const tab = makeUnifiedTab({
      id: 'mirrored-tab',
      entityId: mirrored.id,
      contentType: 'editor',
      worktreeId,
      groupId: 'group'
    })
    store.setState({ openFiles: [mirrored], unifiedTabsByWorktree: { [worktreeId]: [tab] } })
    const before = store.getState()
    const retire = editorTabsRetirement(store.setState, store.getState, before, [tab])
    store.setState((state) => ({
      openFiles: state.openFiles.map((file) => ({ ...file, isDirty: true })),
      unifiedTabsByWorktree: { [worktreeId]: [] }
    }))
    retire([tab])
    expect(
      isWebSessionCloseIntentPending(
        { environmentId: 'env-1' },
        worktreeId,
        toHostSessionTabId(tab.id),
        Date.now()
      )
    ).toBe(false)
  })
})
