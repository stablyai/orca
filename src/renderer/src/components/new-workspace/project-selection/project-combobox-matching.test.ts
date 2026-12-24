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

// The real list holds two ids per project, a plain one and a folder-group one.
const recentIdsFor = (used: readonly string[]): string[] =>
  used.flatMap((name) => [name, `project-group:${name}`])

describe('rankProjectOptions recency', () => {
  it('keeps every used project above an equal match that was never used', () => {
    const used = ['app-05', 'app-03', 'app-09', 'app-01', 'app-07', 'app-02', 'app-08', 'app-04']
    const options = ['app-00', ...used.toSorted()].map((name) => groupOption(name))
    for (const query of ['', 'app']) {
      const ranked = rankProjectOptions(options, query, recentIdsFor(used))
      expect(ranked.map((scored) => scored.option.displayName)).toEqual([...used, 'app-00'])
    }
  })

  it('keeps older used projects in recency order', () => {
    const used = ['one', 'two', 'three', 'four', 'web-dashboard', 'web-app']
    const options = used.toSorted().map((name) => groupOption(name))
    const ranked = rankProjectOptions(options, 'web', recentIdsFor(used))
    expect(ranked.map((scored) => scored.option.displayName)).toEqual(['web-dashboard', 'web-app'])
  })

  it('keeps a better unused match above an older used project', () => {
    const used = ['one', 'two', 'three', 'four', 'web-server']
    const options = [...used, 'web'].map((name) => groupOption(name))
    const ranked = rankProjectOptions(options, 'web', recentIdsFor(used))
    expect(ranked.map((scored) => scored.option.displayName)).toEqual(['web', 'web-server'])
  })
})

describe('rankProjectOptions macOS-decomposed (NFD) names', () => {
  it('keeps highlight offsets aligned to the on-screen decomposed name', () => {
    const decomposed = 'Café'.normalize('NFD')
    const [scored] = rankProjectOptions([groupOption(decomposed)], 'café', [])
    expect(scored.nameHits).toEqual([0, 1, 2, 3, 4])
  })

  it('ranks composed and decomposed spellings of a name identically', () => {
    const composed = rankProjectOptions([groupOption('Café Notes')], 'café', [])
    const decomposed = rankProjectOptions([groupOption('Café Notes'.normalize('NFD'))], 'café', [])
    expect(composed[0].score).toBeGreaterThan(0)
    expect(decomposed[0].score).toBe(composed[0].score)
  })

  it('ranks composed and decomposed spellings identically for a match after a word boundary', () => {
    const composedName = '한글 블로그'
    const decomposedName = composedName.normalize('NFD')
    const [composed] = rankProjectOptions([groupOption(composedName)], '블로그', [])
    const [decomposed] = rankProjectOptions([groupOption(decomposedName)], '블로그', [])
    expect(decomposed.score).toBe(composed.score)
    expect(composed.nameHits).toEqual([3, 4, 5])
    expect(decomposed.nameHits).toEqual([7, 8, 9, 10, 11, 12, 13])
  })

  it('ranks a decomposed name match above a plain detail match', () => {
    const detailMatch = groupOption('Notes', '/Users/me/블로그')
    const nameMatch = groupOption('블로그'.normalize('NFD'), '/Users/me/블로그')
    const [first, second] = rankProjectOptions([detailMatch, nameMatch], '블로그', [])
    expect(first.option).toBe(nameMatch)
    expect(first.nameHits).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(first.detailHits).toEqual([10, 11, 12])
    expect(second.option).toBe(detailMatch)
    expect(first.score).toBeGreaterThan(second.score)
  })

  it('matches Hangul by whole syllable whatever form the name is stored in', () => {
    const composedName = '구나'
    const decomposedName = composedName.normalize('NFD')
    expect(names([groupOption(composedName)], '가')).toEqual([])
    expect(names([groupOption(decomposedName)], '가')).toEqual([])
    const [scored] = rankProjectOptions([groupOption(decomposedName)], '나', [])
    // The highlight covers both jamo of the decomposed syllable, not half of it.
    expect(scored.nameHits).toEqual([2, 3])
  })

  it('finds a composed name from a decomposed (pasted) query', () => {
    expect(names([groupOption('블로그')], '블로그'.normalize('NFD'))).toEqual(['블로그'])
  })

  it('still finds a decomposed name from its unaccented ASCII spelling', () => {
    const cafe = 'Café'.normalize('NFD')
    const resume = 'Résumé'.normalize('NFD')
    expect(names([groupOption(cafe)], 'cafe')).toEqual([cafe])
    expect(names([groupOption(resume)], 'resume')).toEqual([resume])
  })

  it('matches a full-width space name whichever form the name and query use', () => {
    const composed = 'プロジェクト\u3000メモ'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    for (const name of [composed, decomposed]) {
      for (const query of [composed, decomposed]) {
        const [scored] = rankProjectOptions([groupOption(name)], query, [])
        expect(scored?.nameHits).toEqual(Array.from({ length: name.length }, (_, index) => index))
      }
    }
  })

  it('highlights whole decomposed syllables in a detail path', () => {
    const option = groupOption('Folder', '/Users/me/한글'.normalize('NFD'))
    const [scored] = rankProjectOptions([option], '한글', [])
    expect(scored.nameHits).toEqual([])
    expect(scored.detailHits).toEqual([10, 11, 12, 13, 14, 15])
  })
})

const project = (
  id: string,
  displayName: string,
  hostLabels: string[],
  detail = 'Project'
): NewWorkspaceProjectOption => ({
  kind: 'project',
  id,
  projectId: id,
  displayName,
  badgeColor: '#000',
  detail,
  hostLabels
})

describe('rankProjectOptions host queries', () => {
  const options = [
    project('orca', 'orca', ['This Mac', 'build-box']),
    project('docs', 'docs', ['This Mac'])
  ]

  it('keeps only projects on the named host', () => {
    expect(rankProjectOptions(options, 'build orca', []).map((m) => m.option.id)).toEqual(['orca'])
    expect(rankProjectOptions(options, 'build docs', [])).toEqual([])
  })

  it('keeps a checkout whose detail already names the host', () => {
    const checkout = project('orca-build', 'orca', ['build-box'], 'build-box · ~/src/orca')
    expect(rankProjectOptions([checkout], 'build orca', []).map((m) => m.option.id)).toEqual([
      'orca-build'
    ])
    expect(rankProjectOptions([checkout], 'docs orca', [])).toEqual([])
  })

  it('ranks name hits above host-only hits', () => {
    const ids = rankProjectOptions(
      [...options, project('build', 'build-tools', ['This Mac'])],
      'build',
      []
    ).map((m) => m.option.id)
    expect(ids).toEqual(['build', 'orca'])
  })
})
