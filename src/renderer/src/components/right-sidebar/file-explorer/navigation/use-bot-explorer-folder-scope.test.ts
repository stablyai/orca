// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { useAppStore } from '@/store/index'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  resolveBotManagedFolderForReveal,
  useBotExplorerFolderScope
} from './use-bot-explorer-folder-scope'

const mockActiveBot = vi.hoisted((): { current: Bot | null } => ({ current: null }))

vi.mock('@/components/bots/bot-workspace', () => ({
  useBotForWorkspace: () => mockActiveBot.current
}))

describe('resolveBotManagedFolderForReveal', () => {
  it('keeps the selected nested managed folder when both outer and inner folders contain the revealed file', () => {
    const folders = ['/workspace/outer', '/workspace/outer/inner']

    expect(
      resolveBotManagedFolderForReveal(
        '/workspace/outer/inner',
        folders,
        '/workspace/outer/inner/notes.md'
      )
    ).toBe('/workspace/outer/inner')
  })

  it('falls back to the first containing managed folder when the selected folder does not contain the file', () => {
    const folders = ['/workspace/outer', '/workspace/other']

    expect(
      resolveBotManagedFolderForReveal('/workspace/other', folders, '/workspace/outer/readme.md')
    ).toBe('/workspace/outer')
    expect(resolveBotManagedFolderForReveal('/workspace/other', folders, '/outside/file.md')).toBe(
      null
    )
  })
})

describe('useBotExplorerFolderScope manual selection', () => {
  afterEach(() => {
    cleanup()
    mockActiveBot.current = null
    window.localStorage.clear()
    useAppStore.setState({ pendingExplorerReveal: null })
  })

  it('cancels a pending reveal for the active bot workspace before applying a manual folder switch', () => {
    const worktreeId = 'folder:fw-docs-bot'
    mockActiveBot.current = makeBot({
      id: 'bot-manual-switch',
      name: 'Docs Bot',
      folderWorkspaceId: 'fw-docs-bot',
      managedFolders: ['/workspace/a', '/workspace/b']
    })
    useAppStore.setState({
      pendingExplorerReveal: {
        worktreeId,
        filePath: '/workspace/a/file.ts',
        requestId: 1
      }
    })

    const { result } = renderHook(() =>
      useBotExplorerFolderScope({
        activeWorktreeId: worktreeId,
        baseWorktreePath: '/bots/docs-bot',
        isLocalHost: true,
        readOnly: false,
        rightSidebarOpen: false
      })
    )

    expect(result.current.selectedManagedFolder).toBe('/workspace/a')
    expect(result.current.effectiveWorktreePath).toBe('/workspace/a')

    act(() => {
      result.current.setSelectedManagedFolder('/workspace/b')
    })

    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
    expect(result.current.selectedManagedFolder).toBe('/workspace/b')
    expect(result.current.effectiveWorktreePath).toBe('/workspace/b')

    act(() => {
      useAppStore.setState({
        pendingExplorerReveal: {
          worktreeId,
          filePath: '/workspace/a/other.ts',
          requestId: 2
        }
      })
    })
    expect(result.current.selectedManagedFolder).toBe('/workspace/a')

    act(() => {
      result.current.setSelectedManagedFolder(null)
    })

    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
    expect(result.current.selectedManagedFolder).toBeNull()
    expect(result.current.effectiveWorktreePath).toBe('/bots/docs-bot')
  })

  it('leaves pending reveals for other workspaces untouched when manually switching folders', () => {
    const worktreeId = 'folder:fw-docs-bot'
    const otherReveal = {
      worktreeId: 'folder:fw-other-bot',
      filePath: '/workspace/other/file.ts',
      requestId: 3
    }
    mockActiveBot.current = makeBot({
      id: 'bot-manual-switch',
      name: 'Docs Bot',
      folderWorkspaceId: 'fw-docs-bot',
      managedFolders: ['/workspace/a', '/workspace/b']
    })
    useAppStore.setState({ pendingExplorerReveal: otherReveal })

    const { result } = renderHook(() =>
      useBotExplorerFolderScope({
        activeWorktreeId: worktreeId,
        baseWorktreePath: '/bots/docs-bot',
        isLocalHost: true,
        readOnly: false,
        rightSidebarOpen: false
      })
    )

    act(() => {
      result.current.setSelectedManagedFolder('/workspace/b')
    })

    expect(useAppStore.getState().pendingExplorerReveal).toEqual(otherReveal)
    expect(result.current.selectedManagedFolder).toBe('/workspace/b')
  })
})
