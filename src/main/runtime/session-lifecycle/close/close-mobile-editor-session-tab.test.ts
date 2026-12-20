import { describe, expect, it, vi } from 'vitest'
import {
  closeMobileEditorSessionTab,
  type MobileEditorSessionTab
} from './close-mobile-editor-session-tab'
import type { HeadlessEditorRetirementHost } from '../../session-tabs/restoration/headless-editor-tabs'

const WORKTREE_ID = 'repo-1::/work/a'
const EDITOR_TAB: MobileEditorSessionTab = {
  id: 'tab-1',
  type: 'file',
  title: 'App.tsx',
  filePath: '/work/a/src/App.tsx',
  relativePath: 'src/App.tsx',
  language: 'typescript',
  mode: 'edit',
  isDirty: false,
  isActive: true,
  isPinned: true
}

function makeHost(): HeadlessEditorRetirementHost {
  return {
    getWorkspaceSessionForWorktree: () => null,
    saveWorkspaceSessionForWorktree: () => {},
    retireMobileSessionEditorTab: () => {}
  }
}

describe('closeMobileEditorSessionTab force forwarding', () => {
  it('forwards { force: true } to closeSessionTabInWindow when force is true', async () => {
    const closeSessionTabInWindow = vi.fn(async () => {})
    await closeMobileEditorSessionTab(
      makeHost(),
      {
        closeSessionTabInWindow,
        ownsMainLayoutTab: () => false,
        applyLayoutCommand: vi.fn(async () => ({ ok: true, result: { frameSeq: 1 } }))
      },
      WORKTREE_ID,
      EDITOR_TAB,
      true
    )

    expect(closeSessionTabInWindow).toHaveBeenCalledWith(EDITOR_TAB.id, WORKTREE_ID, {
      force: true
    })
  })

  it('omits force options when force is false or undefined', async () => {
    const closeSessionTabInWindow = vi.fn(async () => {})
    await closeMobileEditorSessionTab(
      makeHost(),
      {
        closeSessionTabInWindow,
        ownsMainLayoutTab: () => false,
        applyLayoutCommand: vi.fn(async () => ({ ok: true, result: { frameSeq: 1 } }))
      },
      WORKTREE_ID,
      EDITOR_TAB,
      false
    )

    expect(closeSessionTabInWindow).toHaveBeenCalledWith(EDITOR_TAB.id, WORKTREE_ID, undefined)
  })
})
