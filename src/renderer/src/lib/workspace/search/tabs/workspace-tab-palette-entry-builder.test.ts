import { describe, expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Translate } from '@/i18n/use-translate'
import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import { buildSearchableWorkspaceTabEntries } from './workspace-tab-palette-entry-builder'
import { createWorkspaceTabPaletteIndex } from './workspace-tab-palette-index'
import { searchWorkspaceTabs } from './workspace-tab-palette-results'
import type { BuildSearchableWorkspaceTabsOptions } from './workspace-tab-search-types'

const WORKTREE_ID = 'repo-1::/tmp/ws-1'
const GROUP_ID = 'group-1'

function makeEditorTab(
  id: string,
  contentType: Extract<
    Tab['contentType'],
    'editor' | 'diff' | 'conflict-review' | 'git-graph' | 'check-details'
  >,
  label: string
): Tab {
  return {
    id,
    entityId: id,
    groupId: GROUP_ID,
    worktreeId: WORKTREE_ID,
    contentType,
    label,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function makeOpenFile(overrides: Partial<OpenFile> & Pick<OpenFile, 'id'>): OpenFile {
  return {
    filePath: '/tmp/ws-1',
    relativePath: 'Staged Changes',
    worktreeId: WORKTREE_ID,
    language: 'plaintext',
    isDirty: false,
    mode: 'diff',
    ...overrides
  }
}

function makeOptions(
  tabs: readonly Tab[],
  openFiles: readonly OpenFile[],
  t?: Translate
): BuildSearchableWorkspaceTabsOptions {
  const worktree = makeWorktree(WORKTREE_ID, 'ws-1', { path: '/tmp/ws-1' })
  const group: TabGroup = {
    id: GROUP_ID,
    worktreeId: WORKTREE_ID,
    activeTabId: tabs[0]?.id ?? null,
    tabOrder: tabs.map((tab) => tab.id)
  }
  return {
    worktrees: [worktree],
    repoMap: new Map([['repo-1', { displayName: 'Repo 1' }]]),
    worktreeOrder: new Map([[WORKTREE_ID, 0]]),
    unifiedTabsByWorktree: { [WORKTREE_ID]: tabs },
    tabsByWorktree: {},
    openFiles,
    agentStatusByPaneKey: new AcceptedAgentStatuses(),
    sleepingAgentSessionsByPaneKey: {},
    activeGroupIdByWorktree: { [WORKTREE_ID]: GROUP_ID },
    groupsByWorktree: { [WORKTREE_ID]: [group] },
    activeWorktreeId: WORKTREE_ID,
    activeTabType: 'editor',
    activeTabId: null,
    activeTabIdByWorktree: {},
    activeFileId: openFiles[0]?.id ?? null,
    activeFileIdByWorktree: {},
    activeTabTypeByWorktree: {},
    generatedTitlesEnabled: false,
    chatNames: new Map(),
    ...(t ? { t } : {})
  }
}

const zhHantTranslate: Translate = (key, fallback, options) => {
  const catalog: Record<string, string> = {
    'auto.components.editor.editorLabels.stagedChanges': '已暫存的變更',
    'auto.components.editor.editorLabels.allChanges': '所有變更',
    'auto.components.editor.editorLabels.branchChanges': '分支變更 ({{baseRef}})',
    'auto.components.editor.editorLabels.conflictReview': '衝突檢視',
    'gitGraph.title': 'Git 圖表',
    'auto.components.editor.editorLabels.stagedDiff': '{{name}} (已暫存差異)'
  }
  const template = catalog[key] ?? fallback
  if (!options || typeof options !== 'object') {
    return template
  }
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = Reflect.get(options, name)
    return value === undefined ? '' : String(value)
  })
}

describe('buildSearchableWorkspaceTabEntries', () => {
  it('suppresses synthetic English relativePath secondaryText for combined-diff and virtual tabs', () => {
    const stagedId = `${WORKTREE_ID}::all-diffs::uncommitted::staged`
    const allId = `${WORKTREE_ID}::all-diffs::uncommitted`
    const branchId = `${WORKTREE_ID}::all-diffs::branch::main::1`
    const conflictId = `${WORKTREE_ID}::conflict-review`
    const graphId = `${WORKTREE_ID}::git-graph`

    const tabs = [
      makeEditorTab(stagedId, 'diff', 'Staged Changes'),
      makeEditorTab(allId, 'diff', 'All Changes'),
      makeEditorTab(branchId, 'diff', 'Branch Changes (main)'),
      makeEditorTab(conflictId, 'conflict-review', 'Conflict Review'),
      makeEditorTab(graphId, 'git-graph', 'Git Graph')
    ]
    const openFiles = [
      makeOpenFile({
        id: stagedId,
        relativePath: 'Staged Changes',
        diffSource: 'combined-uncommitted',
        combinedAreaFilter: 'staged'
      }),
      makeOpenFile({
        id: allId,
        relativePath: 'All Changes',
        diffSource: 'combined-all'
      }),
      makeOpenFile({
        id: branchId,
        relativePath: 'Branch Changes (main)',
        diffSource: 'combined-branch',
        branchCompare: {
          baseRef: 'main',
          compareRef: 'main',
          baseOid: 'a',
          headOid: 'b',
          mergeBase: 'a',
          compareVersion: '1'
        }
      }),
      makeOpenFile({
        id: conflictId,
        mode: 'conflict-review',
        relativePath: 'Conflict Review'
      }),
      makeOpenFile({
        id: graphId,
        mode: 'git-graph',
        filePath: graphId,
        relativePath: 'Git Graph'
      })
    ]

    const entries = buildSearchableWorkspaceTabEntries(
      makeOptions(tabs, openFiles, zhHantTranslate)
    )

    expect(entries.map((entry) => [entry.title, entry.secondaryText])).toEqual([
      ['已暫存的變更', ''],
      ['所有變更', ''],
      ['分支變更 (main)', ''],
      ['衝突檢視', ''],
      ['Git 圖表', '']
    ])
    for (const entry of entries) {
      expect(entry.secondarySearchTexts).toEqual([])
    }

    const searchResults = searchWorkspaceTabs(entries, '已暫存')
    expect(searchResults).toHaveLength(1)
    expect(searchResults[0]?.title).toBe('已暫存的變更')
    expect(searchResults[0]?.secondaryText).toBe('')
  })

  it('keeps relativePath secondaryText and path search for real workspace files and single-file diffs', () => {
    const fileId = `${WORKTREE_ID}::src/app.ts`
    const diffId = `${WORKTREE_ID}::diff::staged::src/app.ts`
    const tabs = [
      makeEditorTab(fileId, 'editor', 'app.ts'),
      makeEditorTab(diffId, 'diff', 'app.ts')
    ]
    const openFiles = [
      makeOpenFile({
        id: fileId,
        mode: 'edit',
        filePath: '/tmp/ws-1/src/app.ts',
        relativePath: 'src/app.ts'
      }),
      makeOpenFile({
        id: diffId,
        mode: 'diff',
        diffSource: 'staged',
        filePath: '/tmp/ws-1/src/app.ts',
        relativePath: 'src/app.ts'
      })
    ]

    const entries = buildSearchableWorkspaceTabEntries(
      makeOptions(tabs, openFiles, zhHantTranslate)
    )

    expect(entries.map((entry) => [entry.title, entry.secondaryText])).toEqual([
      ['app.ts', 'src/app.ts'],
      ['app.ts (已暫存差異)', 'src/app.ts']
    ])
    expect(entries[0]?.secondarySearchTexts).toEqual(['src/app.ts', '/tmp/ws-1/src/app.ts'])
    expect(entries[1]?.secondarySearchTexts).toEqual(['src/app.ts', '/tmp/ws-1/src/app.ts'])
  })

  it('re-localizes combined-diff titles when the palette index translator changes', () => {
    const stagedId = `${WORKTREE_ID}::all-diffs::uncommitted::staged`
    const tabs = [makeEditorTab(stagedId, 'diff', 'Staged Changes')]
    const openFiles = [
      makeOpenFile({
        id: stagedId,
        relativePath: 'Staged Changes',
        diffSource: 'combined-uncommitted',
        combinedAreaFilter: 'staged'
      })
    ]
    const enTranslate: Translate = (_key, fallback) => fallback
    const baseOptions = makeOptions(tabs, openFiles, enTranslate)
    const index = createWorkspaceTabPaletteIndex()

    const first = index(baseOptions)
    const sameLocale = index({ ...baseOptions })
    const switched = index({ ...baseOptions, t: zhHantTranslate })

    expect(first[0]?.title).toBe('Staged Changes')
    expect(first[0]?.secondaryText).toBe('')
    expect(sameLocale).toBe(first)
    expect(switched[0]?.title).toBe('已暫存的變更')
    expect(switched[0]?.secondaryText).toBe('')
  })
})
