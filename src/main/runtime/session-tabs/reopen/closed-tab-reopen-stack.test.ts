import { describe, expect, it } from 'vitest'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import {
  closedTabRecordOf,
  ClosedTabReopenStack,
  type ClosedTabRecord
} from './closed-tab-reopen-stack'

const terminal = (id: string, startupCwd: string): ClosedTabRecord => ({
  closedTabId: id,
  kind: 'terminal',
  startupCwd
})
const ownBrowser = (id: string, clientView: string): ClosedTabRecord => ({
  closedTabId: id,
  kind: 'browser',
  url: 'https://example.test/',
  browserTabId: id,
  clientView
})

describe('ClosedTabReopenStack', () => {
  it('preserves server placement only for a saved browser tab with no client host', () => {
    const workspace: WorkspaceLayout = {
      worktreeId: 'wt',
      groups: [],
      tabs: [
        {
          id: 'tab',
          entityId: 'page',
          kind: 'browser',
          createdAt: 1,
          customTitle: null,
          color: null
        }
      ]
    }
    const page = { url: 'https://example.test/', profileId: 'team' }
    const tab = { id: 'page', createdAt: 1 }
    const clientHost = { browserHostClientId: 'desktop', savedAt: 1 }
    expect(closedTabRecordOf(workspace, 'tab', page)).not.toHaveProperty('serverHosted')
    workspace.browserTabs = [{ ...tab, clientHost }]
    expect(closedTabRecordOf(workspace, 'tab', page)).not.toHaveProperty('serverHosted')
    workspace.browserTabs = [tab]
    const clientPage = { ...page, clientHosted: true }
    expect(closedTabRecordOf(workspace, 'tab', clientPage)).not.toHaveProperty('serverHosted')
    expect(closedTabRecordOf(workspace, 'tab', page)).toMatchObject({
      serverHosted: true,
      profileId: 'team'
    })
  })

  it('gives a desktop’s own tab only to that desktop, keeps newest-first, and follows renames and removal', () => {
    const stack = new ClosedTabReopenStack()
    stack.push('wt-a', terminal('t1', '/repo/a/src'))
    stack.push('wt-a', ownBrowser('b1', 'desktop-1'))

    // Another client skips the desktop's tab and takes the older terminal; the tab stays.
    expect(stack.popFor('wt-a', 'phone')?.record.closedTabId).toBe('t1')
    expect(stack.popFor('wt-a', 'phone')).toBeUndefined()
    expect(stack.popFor('wt-a', 'desktop-1')?.record.closedTabId).toBe('b1')
    expect(stack.popFor('wt-a', 'desktop-1')).toBeUndefined()

    stack.push('wt-a', terminal('t2', '/repo/a/src'))
    stack.push('wt-a', terminal('t3', '/elsewhere'))
    stack.rename('wt-a', 'wt-b', (path) => path.replace(/^\/repo\/a(?=\/|$)/, '/repo/b'))
    expect(stack.popFor('wt-a', undefined)).toBeUndefined()
    expect(stack.popFor('wt-b', undefined)?.record).toEqual(terminal('t3', '/elsewhere'))
    expect(stack.popFor('wt-b', undefined)?.record).toEqual(terminal('t2', '/repo/b/src'))

    // An editor's file and view follow the folder; a view-only tab whose id named the old folder goes.
    const editor: ClosedTabRecord = {
      closedTabId: 'e1',
      kind: 'editor',
      contentType: 'editor',
      fileId: 'editor:wt-b:local:%2Frepo%2Fb%2Fx.ts',
      file: { filePath: '/repo/b/x.ts', relativePath: 'x.ts', language: 'typescript' },
      view: {
        view: { mode: 'edit' },
        file: {
          worktreeId: 'wt-b',
          filePath: '/repo/b/x.ts',
          relativePath: 'x.ts',
          language: 'typescript'
        }
      }
    }
    const diffOnly: ClosedTabRecord = {
      closedTabId: 'd1',
      kind: 'editor',
      contentType: 'diff',
      fileId: 'diff:wt-b:/repo/b/y.ts',
      view: {
        view: { mode: 'diff' },
        file: {
          worktreeId: 'wt-b',
          filePath: '/repo/b/y.ts',
          relativePath: 'y.ts',
          language: 'typescript'
        }
      }
    }
    stack.push('wt-b', diffOnly)
    stack.push('wt-b', editor)
    expect(stack.holds('wt-b', 'd1')).toBe(true)
    stack.rename('wt-b', 'wt-c', (path) => path.replace(/^\/repo\/b(?=\/|$)/, '/repo/c'))
    expect(stack.popFor('wt-c', undefined)?.record).toEqual({
      closedTabId: 'e1',
      kind: 'editor',
      contentType: 'editor',
      file: { filePath: '/repo/c/x.ts', relativePath: 'x.ts', language: 'typescript' },
      view: {
        view: { mode: 'edit' },
        file: {
          worktreeId: 'wt-c',
          filePath: '/repo/c/x.ts',
          relativePath: 'x.ts',
          language: 'typescript'
        }
      }
    })
    expect(stack.popFor('wt-c', undefined)).toBeUndefined()

    stack.push('wt-b', terminal('t4', '/repo/b'))
    stack.drop('wt-b')
    expect(stack.popFor('wt-b', undefined)).toBeUndefined()
  })
})
