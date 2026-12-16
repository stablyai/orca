import { describe, expect, it } from 'vitest'
import {
  beginJiraLinkOpenRequest,
  beginLinkOpenRequest,
  isCurrentJiraLinkOpen
} from './link-open-request'

describe('link open requests', () => {
  it('lets every Jira open replace the earlier ones while a picked browser leaves other links alone', () => {
    const clicked = beginJiraLinkOpenRequest(true)
    const picked = beginJiraLinkOpenRequest(false)
    expect(isCurrentJiraLinkOpen(clicked, true)).toBe(false)

    const editorLink = beginLinkOpenRequest()
    expect(isCurrentJiraLinkOpen(picked, false)).toBe(true)

    const next = beginJiraLinkOpenRequest(false)
    expect(isCurrentJiraLinkOpen(picked, false)).toBe(false)
    expect(isCurrentJiraLinkOpen(next, false)).toBe(true)
    expect(editorLink()).toBe(true)
  })
})
