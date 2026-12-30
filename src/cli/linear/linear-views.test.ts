import { describe, expect, it } from 'vitest'
import { parseLinearCustomViewInput } from '#shared/linear/links'

const VIEW_UUID = '923e0ba3-43e8-4c3e-ba7c-086dbdc554ce'

describe('parseLinearCustomViewInput', () => {
  it('parses UUIDs, slugs, standard, sub-path, and team-scoped Linear view URLs', () => {
    expect(parseLinearCustomViewInput(VIEW_UUID)).toEqual({ viewIdOrSlug: VIEW_UUID })
    expect(parseLinearCustomViewInput('release-blocking-issues-b2d9e46c90d1')).toEqual({
      viewIdOrSlug: 'release-blocking-issues-b2d9e46c90d1'
    })
    expect(
      parseLinearCustomViewInput(`https://linear.app/stably/view/${VIEW_UUID}?noRedirect=1`)
    ).toEqual({
      viewIdOrSlug: VIEW_UUID,
      organizationUrlKey: 'stably'
    })
    expect(
      parseLinearCustomViewInput(
        'https://linear.app/stably/view/release-blocking-issues-b2d9e46c90d1/issues'
      )
    ).toEqual({
      viewIdOrSlug: 'release-blocking-issues-b2d9e46c90d1',
      organizationUrlKey: 'stably'
    })
    expect(
      parseLinearCustomViewInput(`https://linear.app/stably/team/STA/view/${VIEW_UUID}/projects`)
    ).toEqual({
      viewIdOrSlug: VIEW_UUID,
      organizationUrlKey: 'stably'
    })
  })

  it('keeps the next spreadsheet cell out of a Linear view ID', () => {
    expect(parseLinearCustomViewInput(`https://linear.app/acme/view/${VIEW_UUID}\t7`)).toEqual({
      viewIdOrSlug: VIEW_UUID,
      organizationUrlKey: 'acme'
    })
  })

  it('accepts the www.linear.app host', () => {
    expect(parseLinearCustomViewInput(`https://www.linear.app/stably/view/${VIEW_UUID}`)).toEqual({
      viewIdOrSlug: VIEW_UUID,
      organizationUrlKey: 'stably'
    })
  })

  it('rejects non-linear hosts, issue URLs, credentials, and non-http protocols', () => {
    expect(parseLinearCustomViewInput('')).toBeNull()
    expect(parseLinearCustomViewInput(`https://evil.com/stably/view/${VIEW_UUID}`)).toBeNull()
    expect(parseLinearCustomViewInput('https://linear.app/stably/issue/STA-1')).toBeNull()
    expect(parseLinearCustomViewInput(`file://linear.app/stably/view/${VIEW_UUID}`)).toBeNull()
    expect(
      parseLinearCustomViewInput(`https://user:pass@linear.app/stably/view/${VIEW_UUID}`)
    ).toBeNull()
  })
})
