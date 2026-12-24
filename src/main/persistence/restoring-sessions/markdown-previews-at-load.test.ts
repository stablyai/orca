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
const BROKEN = 'repo-a::/w/broken'
const RENAMED = 'repo-a::/w/new'

const savedTab = (worktreeId: string, id: string, entityId: string, label = ''): Tab => ({
  id,
  entityId,
  groupId: 'g',
  worktreeId,
  contentType: 'editor',
  label,
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

it('loads a profile’s markdown previews on their own documents, past a workspace it cannot read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-previews-at-load-'))
  try {
    // A lone surrogate, which no id can encode.
    const broken = [savedTab(BROKEN, 'bad', 'markdown-preview::/w/broken/\ud800.md')]
    const oldId = 'markdown-preview::editor:repo-a%3A%3A%2Fw%2Fold:this-computer:%2Fetc%2Fn.md'
    const newId = 'markdown-preview::editor:repo-a%3A%3A%2Fw%2Fnew:this-computer:%2Fetc%2Fn.md'
    const store = new Store({
      dataFile: join(dir, 'data.json'),
      serializedState: JSON.stringify({
        ...getDefaultPersistedState(dir),
        repos: [
          {
            id: 'repo-a',
            path: '/w/app',
            displayName: 'a',
            badgeColor: '#fff',
            addedAt: 1,
            kind: 'git'
          }
        ],
        workspaceSession: {
          ...getDefaultWorkspaceSession(),
          unifiedTabs: {
            [BROKEN]: broken,
            [APP]: [
              savedTab(APP, 'closed', 'markdown-preview::/w/app/docs/a.md', 'docs\\a.md (preview)'),
              savedTab(APP, 'open', 'markdown-preview::/w/app/b.md'),
              savedTab(APP, 'source', '/w/app/b.md'),
              savedTab(APP, 'relative', 'markdown-preview::docs/a.md')
            ],
            [RENAMED]: [savedTab(RENAMED, 'renamed', oldId)]
          },
          openFilesByWorktree: {
            [APP]: [
              {
                filePath: '/w/app/b.md',
                relativePath: 'b.md',
                worktreeId: APP,
                language: 'markdown'
              }
            ]
          },
          activeFileIdByWorktree: { [RENAMED]: oldId }
        }
      })
    })
    const ownedId = 'editor:repo-a%3A%3A%2Fw%2Fapp:local:%2Fw%2Fapp%2Fdocs%2Fa.md'
    expect(store.getHeldLayouts('local')).toEqual({
      [APP]: {
        views: {
          closed: {
            view: { mode: 'markdown-preview', markdownPreviewSourceFileId: ownedId },
            // A profile moved to WSL keeps its Windows label.
            file: { filePath: '/w/app/docs/a.md', relativePath: 'docs/a.md', language: 'markdown' }
          },
          open: {
            view: { mode: 'markdown-preview', markdownPreviewSourceFileId: '/w/app/b.md' },
            file: { filePath: '/w/app/b.md', relativePath: 'b.md', language: 'markdown' }
          }
        }
      },
      [RENAMED]: {
        views: {
          renamed: {
            view: {
              mode: 'markdown-preview',
              markdownPreviewSourceFileId: 'editor:repo-a%3A%3A%2Fw%2Fnew:local:%2Fetc%2Fn.md'
            },
            file: {
              filePath: '/etc/n.md',
              relativePath: '/etc/n.md',
              language: 'markdown',
              runtimeEnvironmentId: null
            }
          }
        }
      }
    })
    const session = store.getWorkspaceSession('local')
    expect(session.unifiedTabs![BROKEN]).toEqual(broken)
    expect(session.unifiedTabs![APP]![0]!.entityId).toBe(`markdown-preview::${ownedId}`)
    // A new workspace at the old path must not find its own id on the renamed one's preview.
    expect(session.unifiedTabs![RENAMED]![0]!.entityId).toBe(newId)
    expect(session.activeFileIdByWorktree).toEqual({ [RENAMED]: newId })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
