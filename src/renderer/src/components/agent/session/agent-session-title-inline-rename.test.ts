import { describe, expect, it } from 'vitest'
import { getAgentSessionTitleRenameCommit } from './agent-session-title-inline-rename'

describe('getAgentSessionTitleRenameCommit', () => {
  it('saves a trimmed custom name', () => {
    expect(getAgentSessionTitleRenameCommit('Old name', '  New name  ')).toEqual({
      kind: 'save',
      title: 'New name'
    })
  })

  it('cancels when the name did not change', () => {
    expect(getAgentSessionTitleRenameCommit('Same name', ' Same name ')).toEqual({
      kind: 'cancel'
    })
  })

  it('clears the custom name when the field is blank, so the automatic title returns', () => {
    expect(getAgentSessionTitleRenameCommit('Old name', '   ')).toEqual({
      kind: 'save',
      title: null
    })
  })
})
