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
const TASK = 'repo-a::/t/web'
const COMPANION = 'repo-b::/t/api'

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

const previewOf = (
  worktreeId: string,
  filePath: string,
  relativePath: string,
  file: { worktreeId?: string; runtimeEnvironmentId?: null } = {}
) => ({
  view: {
    mode: 'markdown-preview',
    markdownPreviewSourceFileId: `editor:${encodeURIComponent(worktreeId)}:local:${encodeURIComponent(filePath)}`
  },
  file: { filePath, relativePath, language: 'markdown', ...file }
})

it('loads a profile’s markdown previews on their own documents, past a workspace it cannot read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-previews-at-load-'))
  try {
    // A lone surrogate, which no id can encode.
    const broken = [savedTab(BROKEN, 'bad', 'markdown-preview::/w/broken/\ud800.md')]
    const companionId =
      'markdown-preview::editor:repo-b%3A%3A%2Ft%2Fapi:this-computer:%2Ft%2Fapi%2FREADME.md'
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
        worktreeMeta: { [COMPANION]: { hostId: 'local' } },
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
            [TASK]: [
              savedTab(TASK, 'companion', companionId, 'README.md (preview)'),
              savedTab(TASK, 'bare', 'markdown-preview::/t/api/B.md', 'B.md (preview)'),
              savedTab(TASK, 'unknown', 'markdown-preview::/t/gone/C.md', 'C.md (preview)')
            ]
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
          }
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
      [TASK]: {
        views: {
          companion: previewOf(COMPANION, '/t/api/README.md', 'README.md', {
            worktreeId: COMPANION,
            runtimeEnvironmentId: null
          }),
          bare: previewOf(COMPANION, '/t/api/B.md', 'B.md', { worktreeId: COMPANION }),
          // Its owner is unknown: `C.md` would name this workspace's own file.
          unknown: previewOf(TASK, '/t/gone/C.md', '/t/gone/C.md')
        }
      }
    })
    const session = store.getWorkspaceSession('local')
    expect(session.unifiedTabs![BROKEN]).toEqual(broken)
    expect(session.unifiedTabs![APP]![0]!.entityId).toBe(`markdown-preview::${ownedId}`)
    expect(session.unifiedTabs![TASK]!.map((tab) => tab.entityId)).toEqual([
      companionId,
      'markdown-preview::editor:repo-b%3A%3A%2Ft%2Fapi:local:%2Ft%2Fapi%2FB.md',
      'markdown-preview::editor:repo-a%3A%3A%2Ft%2Fweb:local:%2Ft%2Fgone%2FC.md'
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
