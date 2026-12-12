import { describe, expect, it } from 'vitest'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import { rankProjectOptions } from './project-combobox-matching'

function groupOption(name: string, detail = 'Folder'): NewWorkspaceProjectOption {
  return {
    kind: 'project-group',
    id: `project-group:${name}`,
    projectGroupId: name,
    displayName: name,
    badgeColor: '',
    detail,
    parentPath: `/Users/me/${name}`,
    connectionId: null
  }
}

const names = (options: readonly NewWorkspaceProjectOption[], query: string): string[] =>
  rankProjectOptions(options, query, []).map((scored) => scored.option.displayName)

describe('rankProjectOptions macOS-decomposed (NFD) names', () => {
  it('finds a folder name macOS stored decomposed from a composed query', () => {
    const decomposed = '블로그'.normalize('NFD')
    expect(decomposed).not.toBe('블로그')
    expect(names([groupOption(decomposed)], '블로그')).toEqual([decomposed])
  })

  it('keeps highlight offsets aligned to the on-screen decomposed name', () => {
    const decomposed = 'Café'.normalize('NFD')
    const [scored] = rankProjectOptions([groupOption(decomposed)], 'café', [])
    expect(scored).toBeDefined()
    const hits = scored.nameHits
    // The highlighted span indexes the original (NFD) string, so the visible text is whole.
    const highlighted = decomposed.slice(hits[0], hits.at(-1)! + 1)
    expect(highlighted.normalize('NFC')).toBe('Café')
    expect(highlighted).toBe(decomposed)
  })

  it('still matches a plain ASCII prefix of a decomposed name', () => {
    expect(names([groupOption('Café'.normalize('NFD'))], 'cafe')).toHaveLength(1)
  })

  it('matches a composed query inside a decomposed detail path as well', () => {
    const option = groupOption('Folder', '/Users/me/한글'.normalize('NFD'))
    const [scored] = rankProjectOptions([option], '한글', [])
    expect(scored).toBeDefined()
    expect(scored.detailHits.length).toBeGreaterThan(0)
  })
})
