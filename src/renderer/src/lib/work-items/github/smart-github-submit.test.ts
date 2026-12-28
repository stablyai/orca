import { describe, expect, it } from 'vitest'
import { getSmartGitHubSubmitIntent } from './smart-github-submit'

describe('getSmartGitHubSubmitIntent', () => {
  it('parses direct issue, PR, and positive hash-number inputs', () => {
    expect(getSmartGitHubSubmitIntent('https://github.com/stablyai/orca/issues/42')).toEqual({
      kind: 'link',
      owner: 'stablyai',
      repo: 'orca',
      host: 'github.com',
      number: 42,
      type: 'issue'
    })
    expect(getSmartGitHubSubmitIntent('https://ghe.example.com:8443/org/repo/pull/7')).toEqual({
      kind: 'link',
      owner: 'org',
      repo: 'repo',
      host: 'ghe.example.com:8443',
      number: 7,
      type: 'pr'
    })
    expect(getSmartGitHubSubmitIntent('#123')).toEqual({
      kind: 'hash-number',
      number: 123
    })
  })

  it('finds a GitHub issue or PR URL after earlier non-item URLs in pasted text', () => {
    expect(
      getSmartGitHubSubmitIntent(
        'Compare https://staging.example.com/app with https://github.com/stablyai/orca/pull/42'
      )
    ).toEqual({
      kind: 'link',
      owner: 'stablyai',
      repo: 'orca',
      host: 'github.com',
      number: 42,
      type: 'pr'
    })
    expect(
      getSmartGitHubSubmitIntent(
        'Repo https://github.com/stablyai/orca issue https://github.com/stablyai/orca/issues/99'
      )
    ).toEqual({
      kind: 'link',
      owner: 'stablyai',
      repo: 'orca',
      host: 'github.com',
      number: 99,
      type: 'issue'
    })
  })

  it('extracts GitHub URLs wrapped in brackets, quotes, backticks, or prose punctuation', () => {
    const expected = {
      kind: 'link',
      owner: 'stablyai',
      repo: 'orca',
      host: 'github.com',
      number: 42,
      type: 'issue'
    } as const

    expect(getSmartGitHubSubmitIntent('Fix <https://github.com/stablyai/orca/issues/42>')).toEqual(
      expected
    )
    expect(getSmartGitHubSubmitIntent('Fix "https://github.com/stablyai/orca/issues/42"')).toEqual(
      expected
    )
    expect(getSmartGitHubSubmitIntent('Fix `https://github.com/stablyai/orca/issues/42`')).toEqual(
      expected
    )
    expect(
      getSmartGitHubSubmitIntent(
        '[https://example.com](https://github.com/stablyai/orca/issues/42)'
      )
    ).toEqual(expected)
    expect(getSmartGitHubSubmitIntent('See https://github.com/stablyai/orca/issues/42:')).toEqual(
      expected
    )
    expect(getSmartGitHubSubmitIntent('See https://github.com/stablyai/orca/issues/42!')).toEqual(
      expected
    )
  })

  it('parses schemeless github.com URLs in text without matching lookalike hosts', () => {
    expect(getSmartGitHubSubmitIntent('Fix github.com/stablyai/orca/issues/42 now')).toEqual({
      kind: 'link',
      owner: 'stablyai',
      repo: 'orca',
      host: 'github.com',
      number: 42,
      type: 'issue'
    })
    expect(getSmartGitHubSubmitIntent('See (www.github.com/stablyai/orca/pull/15)')).toEqual({
      kind: 'link',
      owner: 'stablyai',
      repo: 'orca',
      host: 'github.com',
      number: 15,
      type: 'pr'
    })
    expect(getSmartGitHubSubmitIntent('Check notgithub.com/stablyai/orca/issues/42')).toBeNull()
  })

  it('rejects #0 and non-issue text', () => {
    expect(getSmartGitHubSubmitIntent('#0')).toBeNull()
    expect(getSmartGitHubSubmitIntent('')).toBeNull()
    expect(getSmartGitHubSubmitIntent('See https://example.com/docs')).toBeNull()
  })
})
