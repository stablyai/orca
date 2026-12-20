// @vitest-environment happy-dom
// Expanding a loaded or loading section starts no load, so it must leave no wake for a later passive one (E9).
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'

const { loadPRFileContents } = vi.hoisted(() => ({
  loadPRFileContents: vi.fn((_args: { wakeWslDistro?: boolean }) => new Promise(() => {}))
}))
vi.mock('../cache/file-content', () => ({
  loadPRFileContents,
  evictPRFileContentRequest: vi.fn()
}))

import { usePRFileSectionLoader } from './section-loader'

it.each([
  ['re-expanding a section already loaded', 'loaded', 'toggle'],
  ['Expand all over a collapsed section still loading', 'loading', 'expand-all']
] as const)('%s leaves no wake for a passive load after a reset', (_label, held, click) => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  loadPRFileContents.mockClear()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loader reads only path and collapsed.
  const section = { path: 'a.ts', collapsed: true } as DiffSection
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loader passes the file through to the mocked read.
  const file = { path: 'a.ts', isBinary: false } as GitHubPRFile
  const refs = {
    sectionsRef: { current: [section] },
    loadedIndicesRef: { current: new Set(held === 'loaded' ? [0] : []) },
    loadingIndicesRef: { current: new Set(held === 'loading' ? [0] : []) },
    wakeIndicesRef: { current: new Set<number>() },
    generationRef: { current: 0 }
  }
  const { result } = renderHook(() =>
    usePRFileSectionLoader({
      ...refs,
      fileByPath: new Map([['a.ts', file]]),
      repoPath: 'C:\\src\\app',
      repoId: 'repo-1',
      prNumber: 7,
      headSha: 'h',
      baseSha: 'b',
      setSections: vi.fn(),
      setSectionHeights: vi.fn()
    })
  )
  act(() =>
    click === 'toggle'
      ? result.current.toggleSection(0)
      : result.current.setAllSectionsCollapsed(false)
  )

  // A new head resets what is loaded and loading; the section then scrolls in and loads passively.
  refs.loadedIndicesRef.current.clear()
  refs.loadingIndicesRef.current.clear()
  refs.sectionsRef.current = [{ ...section, collapsed: false }]
  act(() => result.current.loadSection(0))

  const passiveLoad = loadPRFileContents.mock.calls[0]?.[0]
  expect(passiveLoad).toMatchObject({ file, headSha: 'h' })
  expect(passiveLoad).not.toHaveProperty('wakeWslDistro')
  vi.unstubAllGlobals()
})
