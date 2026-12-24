import { describe, expect, it } from 'vitest'
import { stripGitLabDraftTitlePrefix } from './merge-request-draft-title'

describe('stripGitLabDraftTitlePrefix', () => {
  it('strips stacked draft and WIP prefixes as well as leading whitespace', () => {
    expect(stripGitLabDraftTitlePrefix('Draft: WIP: Fix bug')).toBe('Fix bug')
    expect(stripGitLabDraftTitlePrefix('[Draft] (WIP) Draft - Fix bug')).toBe('Fix bug')
    expect(stripGitLabDraftTitlePrefix('  Draft: Fix bug')).toBe('Fix bug')
    expect(stripGitLabDraftTitlePrefix('Draft: Fix bug')).toBe('Fix bug')
    expect(stripGitLabDraftTitlePrefix('Drafting a new design')).toBeNull()
    expect(stripGitLabDraftTitlePrefix('Fix bug')).toBeNull()
  })
})
