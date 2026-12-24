import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import type { Tab } from '../../../shared/workspace-layout/tab-groups/tab-types'
import { Store } from '../loading-store/store'

const APP = 'repo-a::/w/app'
const EMPTY = 'repo-a::/w/empty'
const LIB = 'repo-a::/w/lib'

const editorTab = (worktreeId: string, id: string, entityId: string): Tab => ({
  id,
  entityId,
  groupId: `group-${worktreeId}`,
  worktreeId,
  contentType: 'editor',
  label: id,
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

const group = (worktreeId: string, activeTabId: string, tabOrder: string[]) => ({
  id: `group-${worktreeId}`,
  worktreeId,
  activeTabId,
  tabOrder,
  recentTabIds: tabOrder
})

const file = (worktreeId: string, filePath: string) => ({
  filePath,
  relativePath: filePath,
  worktreeId,
  language: 'typescript'
})

it('drops only editor tabs no workspace saved a file for, in workspaces without terminals (#27983)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-orphan-editor-tabs-'))
  try {
    const store = new Store({
      dataFile: join(dir, 'data.json'),
      serializedState: JSON.stringify({
        ...getDefaultPersistedState(dir),
        repos: [
          {
            id: 'repo-a',
            path: '/w',
            displayName: 'a',
            badgeColor: '#fff',
            addedAt: 1,
            kind: 'git'
          }
        ],
        workspaceSession: {
          ...getDefaultWorkspaceSession(),
          unifiedTabs: {
            [APP]: [
              editorTab(APP, 'orphan', '/w/app/a.ts'),
              editorTab(
                APP,
                'orphan-owned',
                'editor:repo-a%3A%3A%2Fw%2Fapp:local:%2Fw%2Fapp%2Fa.ts'
              ),
              editorTab(APP, 'own', '/w/app/b.ts'),
              editorTab(APP, 'beside', '/w/lib/c.ts'),
              editorTab(
                APP,
                'beside-owned',
                'editor:repo-a%3A%3A%2Fw%2Flib:local:%2Fw%2Flib%2Fc.ts'
              ),
              editorTab(APP, 'other-host', '/srv/d.ts'),
              editorTab(
                APP,
                'preview',
                'markdown-preview::editor:repo-a%3A%3A%2Fw%2Fapp:local:%2Fw%2Fapp%2Fe.md'
              )
            ],
            [EMPTY]: [editorTab(EMPTY, 'last', '/w/empty/a.ts')]
          },
          tabGroups: {
            [APP]: [
              group(APP, 'orphan', [
                'own',
                'beside',
                'beside-owned',
                'other-host',
                'preview',
                'orphan-owned',
                'orphan'
              ])
            ],
            [EMPTY]: [group(EMPTY, 'last', ['last'])]
          },
          openFilesByWorktree: {
            [APP]: [file(APP, '/w/app/b.ts')],
            [LIB]: [file(LIB, '/w/lib/c.ts')]
          }
        },
        workspaceSessionsByHostId: {
          'ssh:box': {
            ...getDefaultWorkspaceSession(),
            openFilesByWorktree: { [APP]: [file(APP, '/srv/d.ts')] }
          }
        }
      })
    })

    const session = store.getWorkspaceSession()
    const kept = ['own', 'beside', 'beside-owned', 'other-host', 'preview']
    expect(session.unifiedTabs?.[APP]?.map((tab) => tab.id)).toEqual(kept)
    expect(session.tabGroups?.[APP]).toMatchObject([{ tabOrder: kept, activeTabId: 'preview' }])
    expect(session.unifiedTabs?.[EMPTY] ?? []).toEqual([])
    expect(session.tabGroups?.[EMPTY] ?? []).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
