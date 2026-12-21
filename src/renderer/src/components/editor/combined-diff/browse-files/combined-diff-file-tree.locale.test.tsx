// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { i18n, setRendererUiLanguage } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { CombinedDiffFileTree } from './combined-diff-file-tree'
import * as treeRows from './combined-diff-file-tree-rows'

const frenchHeadings = ['Modifications', 'Stagées', 'Fichiers non suivis']
let previousLanguage: string
let previousFrench: Record<string, unknown> | undefined

beforeEach(async () => {
  previousLanguage = i18n.language
  previousFrench = i18n.getResourceBundle('fr', 'translation')
  await setRendererUiLanguage('en')
  i18n.removeResourceBundle('fr', 'translation')
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  i18n.removeResourceBundle('fr', 'translation')
  if (previousFrench) {
    i18n.addResourceBundle('fr', 'translation', previousFrench)
  }
  await i18n.changeLanguage(previousLanguage)
})

function renderTree(mode: 'all' | 'uncommitted') {
  const rowsSpy = vi.spyOn(treeRows, 'CombinedDiffFileTreeRows')
  const entries = [
    { path: 'alpha.ts', status: 'modified', area: 'unstaged' },
    { path: 'other.ts', status: 'modified', area: 'unstaged' },
    { path: 'beta.md', status: 'added', area: 'staged' },
    { path: 'notes.txt', status: 'untracked', area: 'untracked' }
  ] as const
  const { container } = render(
    <TranslationScopeProvider>
      <CombinedDiffFileTree
        mode={mode}
        worktreePath="/repo"
        entries={mode === 'all' ? [...entries, { path: 'gamma.ts', status: 'modified' }] : entries}
        sectionIndexByKey={new Map()}
        activeSectionKey={null}
        viewedSectionKeys={new Set()}
        collapsed={false}
        onCollapsedChange={vi.fn()}
        onNavigate={vi.fn()}
      />
    </TranslationScopeProvider>
  )

  function rowsFor(area: string) {
    const call = rowsSpy.mock.calls.findLast(([props]) => props.rows[0]?.area === area)
    if (!call) {
      throw new Error(`Missing rows for ${area}`)
    }
    return call[0].rows
  }

  const areas = ['unstaged', 'staged', 'untracked']
  if (mode === 'all') {
    areas.push('combined-branch')
  }
  const snapshots = areas.map((area) => {
    const rows = rowsFor(area)
    return { area, rows, nodes: [...rows] }
  })
  return {
    headings() {
      const groups = container.querySelectorAll('[data-list-fold-key^="group:"]')
      return Array.from(groups, (group) => group.textContent)
    },
    rowsFor,
    expectStableRows() {
      for (const { area, rows, nodes } of snapshots) {
        const current = rowsFor(area)
        expect(current).toBe(rows)
        nodes.forEach((node, index) => expect(current[index]).toBe(node))
      }
    }
  }
}

it('refreshes all headings on language change without rebuilding the file rows', async () => {
  const tree = renderTree('all')
  expect(tree.headings()).toEqual(['Changes', 'Staged', 'Untracked Files', 'Committed'])
  expect(screen.getByRole('textbox', { name: 'Filter files...' })).toBeTruthy()
  const beforeFilter = tree.rowsFor('unstaged')

  await act(async () => {
    await setRendererUiLanguage('fr')
  })
  expect(tree.headings()).toEqual([...frenchHeadings, 'Committées'])
  tree.expectStableRows()

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'alpha' } })
  expect(tree.rowsFor('unstaged')).not.toBe(beforeFilter)
  expect(tree.rowsFor('unstaged').map((row) => row.path)).toEqual(['alpha.ts'])
})

it('refreshes uncommitted headings when the active catalog changes in place', async () => {
  await setRendererUiLanguage('fr')
  const tree = renderTree('uncommitted')
  expect(tree.headings()).toEqual(frenchHeadings)

  const key = 'auto.components.right.sidebar.SourceControl.d4ef4bafc5'
  act(() => {
    i18n.addResource('fr', 'translation', key, 'FR2')
  })
  expect(tree.headings()).toEqual(['FR2', 'Stagées', 'Fichiers non suivis'])
  tree.expectStableRows()
})
