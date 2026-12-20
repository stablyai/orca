// @vitest-environment happy-dom
// Expanding an already loaded section loads nothing, so it must leave no wake for a later passive load (E9).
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

it('does not wake a passive reload after expanding a section that was already loaded', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loader reads only path and collapsed.
  const section = { path: 'a.ts', collapsed: true } as DiffSection
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loader passes the file through to the mocked read.
  const file = { path: 'a.ts', isBinary: false } as GitHubPRFile
  const refs = {
    sectionsRef: { current: [section] },
    loadedIndicesRef: { current: new Set([0]) },
    loadingIndicesRef: { current: new Set<number>() },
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
  act(() => result.current.toggleSection(0))

  // A new head resets what is loaded; the section now loads passively.
  refs.loadedIndicesRef.current.clear()
  refs.sectionsRef.current = [{ ...section, collapsed: false }]
  act(() => result.current.loadSection(0))

  expect(loadPRFileContents).toHaveBeenCalledTimes(1)
  expect(loadPRFileContents.mock.calls[0]?.[0].wakeWslDistro).toBeUndefined()
  vi.unstubAllGlobals()
})
