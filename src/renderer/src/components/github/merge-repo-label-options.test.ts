import { describe, expect, it } from 'vitest'
import { mergeRepoLabelOptions } from './merge-repo-label-options'

describe('mergeRepoLabelOptions', () => {
  it('offers every repo label once, keeping the first repo casing and the first known color', () => {
    expect(
      mergeRepoLabelOptions(
        [
          [{ name: 'wontfix', color: 'ffffff' }, { name: 'bug' }],
          [
            { name: 'agent:queued', color: 'fbca04' },
            { name: 'Bug', color: 'b60205' },
            { name: 'WontFix', color: '000000' }
          ]
        ],
        []
      )
    ).toEqual([
      { key: 'agent:queued', primary: 'agent:queued', color: 'fbca04' },
      { key: 'bug', primary: 'bug', color: 'b60205' },
      { key: 'wontfix', primary: 'wontfix', color: 'ffffff' }
    ])
  })

  it('keys a merged label by the casing already in the query, so it can be deselected', () => {
    expect(mergeRepoLabelOptions([[{ name: 'bug' }], [{ name: 'Bug' }]], ['Bug'])).toEqual([
      { key: 'Bug', primary: 'bug', color: undefined }
    ])
  })
})
