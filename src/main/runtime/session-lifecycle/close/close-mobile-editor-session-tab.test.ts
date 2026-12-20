import { describe, expect, it, vi } from 'vitest'
import { SESSION_TAB_NOT_FOUND_ERROR } from '../../../../shared/workspace-layout/client-views/session-tab-close'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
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
    setWorkspaceSessionForWorktree: () => {},
    hydrateHeadlessMobileSessionTabsFromWorkspaceSession: () => undefined,
    notifyMobileSessionTabsChanged: () => {},
    mobileSessionTabsByWorktree: new Map(),
    storeMobileSessionSnapshot: () => {}
  }
}

function makeApplyLayoutCommand() {
  return vi.fn(async (): Promise<LayoutApplyReply> => ({
    ok: true,
    frameSeq: 1,
    result: { closed: [] }
  }))
}

describe('closeMobileEditorSessionTab force forwarding', () => {
  it('forwards { force: true } only when force and allowWindowEditorForce are both true', async () => {
    const closeSessionTabInWindow = vi.fn(async () => {})
    await closeMobileEditorSessionTab(
      makeHost(),
      {
        closeSessionTabInWindow,
        ownsMainLayoutTab: () => false,
        applyLayoutCommand: makeApplyLayoutCommand()
      },
      WORKTREE_ID,
      EDITOR_TAB,
      true,
      true
    )

    expect(closeSessionTabInWindow).toHaveBeenCalledWith(EDITOR_TAB.id, WORKTREE_ID, {
      force: true
    })
  })

  it('omits { force: true } when allowWindowEditorForce is omitted (fail-closed)', async () => {
    const closeSessionTabInWindow = vi.fn(async () => {})
    await closeMobileEditorSessionTab(
      makeHost(),
      {
        closeSessionTabInWindow,
        ownsMainLayoutTab: () => false,
        applyLayoutCommand: makeApplyLayoutCommand()
      },
      WORKTREE_ID,
      EDITOR_TAB,
      true
    )

    expect(closeSessionTabInWindow).toHaveBeenCalledWith(EDITOR_TAB.id, WORKTREE_ID, undefined)
  })

  it('omits force options when force is false or undefined', async () => {
    const closeSessionTabInWindow = vi.fn(async () => {})
    await closeMobileEditorSessionTab(
      makeHost(),
      {
        closeSessionTabInWindow,
        ownsMainLayoutTab: () => false,
        applyLayoutCommand: makeApplyLayoutCommand()
      },
      WORKTREE_ID,
      EDITOR_TAB,
      false,
      true
    )

    expect(closeSessionTabInWindow).toHaveBeenCalledWith(EDITOR_TAB.id, WORKTREE_ID, undefined)
  })

  it('omits { force: true } when allowWindowEditorForce is false', async () => {
    const closeSessionTabInWindow = vi.fn(async () => {})
    await closeMobileEditorSessionTab(
      makeHost(),
      {
        closeSessionTabInWindow,
        ownsMainLayoutTab: () => false,
        applyLayoutCommand: makeApplyLayoutCommand()
      },
      WORKTREE_ID,
      EDITOR_TAB,
      true,
      false
    )

    expect(closeSessionTabInWindow).toHaveBeenCalledWith(EDITOR_TAB.id, WORKTREE_ID, undefined)
  })

  it('passes refusePinned: true in closeTabs layout command when force is false', async () => {
    const applyLayoutCommand = makeApplyLayoutCommand()
    await closeMobileEditorSessionTab(
      makeHost(),
      {
        closeSessionTabInWindow: async () => {
          throw new Error(SESSION_TAB_NOT_FOUND_ERROR)
        },
        ownsMainLayoutTab: () => true,
        applyLayoutCommand
      },
      WORKTREE_ID,
      EDITOR_TAB,
      false
    )

    expect(applyLayoutCommand).toHaveBeenCalledWith({
      type: 'closeTabs',
      workspace: WORKTREE_ID,
      tabIds: [EDITOR_TAB.id],
      refusePinned: true
    })
  })
})
