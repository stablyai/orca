import { describe, expect, it } from 'vitest'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { terminalSurfaceCloseMutation } from '../../terminal/surface/terminal-surface-close'
import { assertSetupTabMayClose } from './mobile-session-setup-close-guard'

const guard = (overrides: { pinned?: boolean; leafId?: string } = {}) => ({
  autoCloseSetup: {
    isPinned: () => overrides.pinned === true,
    leafId: overrides.leafId ?? 'leaf-setup',
    ptyId: 'pty-setup'
  }
})
const pane = (parentTabId: string, leafId: string, ptyId: string | null = null) => ({
  type: 'terminal',
  id: `${parentTabId}::${leafId}`,
  parentTabId,
  leafId,
  ptyId
})
const shell = pane('tab-shell', 'leaf-shell', 'pty-shell')
const closes = (options: ReturnType<typeof guard>, rows: ReturnType<typeof pane>[]) =>
  (() => assertSetupTabMayClose(options, rows, 'tab-setup')) satisfies () => void

function persistedSession(
  tabIds: string[],
  setupLeaves: string[] = ['leaf-setup']
): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: 'wt',
    activeTabId: tabIds[0] ?? null,
    tabsByWorktree: {
      wt: tabIds.map((id, index) => ({
        id,
        ptyId: id === 'tab-setup' ? 'pty-setup' : `pty-${id}`,
        worktreeId: 'wt',
        title: id,
        customTitle: null,
        color: null,
        sortOrder: index,
        createdAt: 1
      }))
    },
    terminalLayoutsByTabId: {
      'tab-setup': {
        root:
          setupLeaves.length === 1
            ? { type: 'leaf', leafId: setupLeaves[0] }
            : {
                type: 'split',
                direction: 'horizontal',
                ratio: 0.5,
                first: { type: 'leaf', leafId: setupLeaves[0] },
                second: { type: 'leaf', leafId: setupLeaves[1] }
              },
        activeLeafId: setupLeaves[0],
        expandedLeafId: null,
        ptyIdsByLeafId: { [setupLeaves[0]]: 'pty-setup' }
      }
    }
  }
}

describe('assertSetupTabMayClose', () => {
  it('lets a lone Setup pane with another tab close', () => {
    expect(closes(guard(), [pane('tab-setup', 'leaf-setup', 'pty-setup'), shell])).not.toThrow()
  })

  it('refuses a Setup tab split into two panes while another tab exists', () => {
    const rows = [pane('tab-setup', 'leaf-setup', 'pty-setup'), pane('tab-setup', 'leaf-2'), shell]
    expect(closes(guard(), rows)).toThrow('setup_tab_kept')
  })

  it.each([
    ['it is the only tab', [pane('tab-setup', 'leaf-setup')], guard()],
    ['it is pinned', [pane('tab-setup', 'leaf-setup'), shell], guard({ pinned: true })],
    ['its pane is no longer the observed one', [pane('tab-setup', 'leaf-other'), shell], guard()],
    [
      'its pane now runs another process',
      [pane('tab-setup', 'leaf-setup', 'pty-new'), shell],
      guard()
    ]
  ])('refuses when %s', (_name, rows, options) => {
    expect(closes(options, rows)).toThrow('setup_tab_kept')
  })

  it('ignores a close that is not an auto-close', () => {
    expect(() => assertSetupTabMayClose({}, [], 'tab-setup')).not.toThrow()
  })
})

describe('durable headless Setup auto-close guard', () => {
  it('refuses to commit when an earlier queued durable close removed the only other tab', () => {
    let session = persistedSession(['tab-setup', 'tab-shell'])
    const closeShell = terminalSurfaceCloseMutation({
      worktreeId: 'wt',
      target: { kind: 'tab', tabId: 'tab-shell' },
      options: { reason: 'user' },
      requestedSession: session,
      ownerMatches: () => true,
      hostIds: () => ['local'],
      getSession: () => session,
      setSession: (next) => {
        session = next
      },
      onClosed: () => {}
    })
    const closeSetup = terminalSurfaceCloseMutation({
      worktreeId: 'wt',
      target: { kind: 'tab', tabId: 'tab-setup' },
      options: {
        reason: 'user',
        autoCloseSetup: { leafId: 'leaf-setup', ptyId: 'pty-setup' }
      },
      requestedSession: session,
      ownerMatches: () => true,
      hostIds: () => ['local'],
      getSession: () => session,
      setSession: (next) => {
        session = next
      },
      onClosed: () => {}
    })
    expect(closeShell().value).toBeUndefined()
    const outcome = closeSetup()
    expect(outcome.value?.message).toBe('setup_tab_kept')
    expect(outcome.persist).toBe(false)
    expect(session.tabsByWorktree.wt?.map((tab) => tab.id)).toEqual(['tab-setup'])
  })

  it('refuses to commit when the Setup tab was concurrently split in durable state', () => {
    let session = persistedSession(['tab-setup', 'tab-shell'], ['leaf-setup', 'leaf-2'])
    const outcome = terminalSurfaceCloseMutation({
      worktreeId: 'wt',
      target: { kind: 'tab', tabId: 'tab-setup' },
      options: {
        reason: 'user',
        autoCloseSetup: { leafId: 'leaf-setup', ptyId: 'pty-setup' }
      },
      requestedSession: session,
      ownerMatches: () => true,
      hostIds: () => ['local'],
      getSession: () => session,
      setSession: (next) => {
        session = next
      },
      onClosed: () => {}
    })()
    expect(outcome.value?.message).toBe('setup_tab_kept')
    expect(outcome.persist).toBe(false)
    expect(session.tabsByWorktree.wt?.map((tab) => tab.id)).toEqual(['tab-setup', 'tab-shell'])
  })

  it('commits when another tab still remains and the Setup pane is unchanged', () => {
    let session = persistedSession(['tab-setup', 'tab-shell'])
    const outcome = terminalSurfaceCloseMutation({
      worktreeId: 'wt',
      target: { kind: 'tab', tabId: 'tab-setup' },
      options: {
        reason: 'user',
        autoCloseSetup: { leafId: 'leaf-setup', ptyId: 'pty-setup' }
      },
      requestedSession: session,
      ownerMatches: () => true,
      hostIds: () => ['local'],
      getSession: () => session,
      setSession: (next) => {
        session = next
      },
      onClosed: () => {}
    })()
    expect(outcome.value).toBeUndefined()
    expect(session.tabsByWorktree.wt?.map((tab) => tab.id)).toEqual(['tab-shell'])
  })

  it('refuses at both snapshot check and durable commit if driving input arrived after dispatch', () => {
    let typed = false
    const guard = {
      isPinned: () => false,
      hasUserDrivenInput: () => typed,
      leafId: 'leaf-setup',
      ptyId: 'pty-setup'
    }
    typed = true
    expect(() =>
      assertSetupTabMayClose(
        { autoCloseSetup: guard },
        [
          {
            type: 'terminal',
            id: 'tab-setup::leaf-setup',
            parentTabId: 'tab-setup',
            leafId: 'leaf-setup',
            ptyId: 'pty-setup'
          },
          {
            type: 'terminal',
            id: 'tab-shell::leaf-shell',
            parentTabId: 'tab-shell',
            leafId: 'leaf-shell',
            ptyId: 'pty-shell'
          }
        ],
        'tab-setup'
      )
    ).toThrow('setup_tab_kept')

    let session = persistedSession(['tab-setup', 'tab-shell'])
    const outcome = terminalSurfaceCloseMutation({
      worktreeId: 'wt',
      target: { kind: 'tab', tabId: 'tab-setup' },
      options: { reason: 'user', autoCloseSetup: guard },
      requestedSession: session,
      ownerMatches: () => true,
      hostIds: () => ['local'],
      getSession: () => session,
      setSession: (next) => {
        session = next
      },
      onClosed: () => {}
    })()
    expect(outcome.value?.message).toBe('setup_tab_kept')
    expect(outcome.persist).toBe(false)
    expect(session.tabsByWorktree.wt?.map((tab) => tab.id)).toEqual(['tab-setup', 'tab-shell'])
  })
})
