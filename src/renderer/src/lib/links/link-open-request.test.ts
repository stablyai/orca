import { describe, expect, it } from 'vitest'
import {
  beginJiraLinkOpenRequest,
  beginLinkOpenRequest,
  claimLinkOpenRequest,
  isCurrentJiraLinkOpen
} from './link-open-request'

describe('link open requests', () => {
  it('lets every Jira open replace the earlier ones while a browser choice or a late plugin consent leaves other links alone', () => {
    const clicked = beginJiraLinkOpenRequest(true)
    const picked = beginJiraLinkOpenRequest(false)
    expect(isCurrentJiraLinkOpen(clicked, true)).toBe(false)

    const editorLink = beginLinkOpenRequest()
    expect(isCurrentJiraLinkOpen(picked, false)).toBe(true)

    const next = beginJiraLinkOpenRequest(false)
    expect(isCurrentJiraLinkOpen(picked, false)).toBe(false)
    expect(isCurrentJiraLinkOpen(next, false)).toBe(true)
    expect(editorLink()).toBe(true)

    // A plugin consent that arrives after a newer browser choice or link keeps the current link.
    const consentAfterPick = beginJiraLinkOpenRequest(false)
    beginJiraLinkOpenRequest(false)
    claimLinkOpenRequest(consentAfterPick)
    expect(editorLink()).toBe(true)
    const consentAfterLink = beginJiraLinkOpenRequest(false)
    const laterLink = beginLinkOpenRequest()
    claimLinkOpenRequest(consentAfterLink)
    expect(laterLink()).toBe(true)

    const consented = beginJiraLinkOpenRequest(false)
    claimLinkOpenRequest(consented)
    expect(laterLink()).toBe(false)
    expect(isCurrentJiraLinkOpen(consented, true)).toBe(true)
  })
})
