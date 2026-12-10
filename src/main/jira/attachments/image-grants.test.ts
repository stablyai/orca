import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JiraSite } from '../../../shared/jira/jira-types'
import { jiraImageReference } from '../../../shared/jira/jira-attachment-image'
import { _resetAttachmentImageCache, clearAttachmentImagesForSite } from './image-cache'
import { attachmentImageGrant, registerAttachmentImageGrant } from './image-grants'

const site: JiraSite = {
  id: 'grant-site',
  siteUrl: 'https://jira.example.test',
  displayName: 'Jira',
  accountId: 'viewer',
  email: '',
  authType: 'server'
}

function grantReference(id: string): string {
  const reference = jiraImageReference(
    registerAttachmentImageGrant(site, {
      kind: 'avatar',
      id,
      url: `https://jira.example.test/${id}`
    })
  )
  if (!reference) {
    throw new Error('expected a Jira image reference')
  }
  return reference
}

afterEach(() => {
  vi.useRealTimers()
  _resetAttachmentImageCache()
})

describe('Jira image grants', () => {
  it('reuses a live grant and keeps its identity when refreshed', () => {
    const reference = grantReference('a')
    const grant = attachmentImageGrant(reference)
    expect(grantReference('a')).toBe(reference)
    expect(attachmentImageGrant(reference)).toBe(grant)
  })

  it('revokes a refreshed grant only after its renewed TTL', () => {
    vi.useFakeTimers()
    const first = grantReference('first')
    vi.advanceTimersByTime(20 * 60_000)
    const second = grantReference('second')
    expect(grantReference('first')).toBe(first)
    vi.advanceTimersByTime(20 * 60_000)
    expect(attachmentImageGrant(first)).not.toBeNull()
    vi.advanceTimersByTime(10 * 60_000)
    expect(attachmentImageGrant(second)).toBeNull()
    expect(attachmentImageGrant(first)).toBeNull()
  })

  it('issues a new reference after the site image epoch changes', () => {
    const reference = grantReference('a')
    clearAttachmentImagesForSite(site.id)
    expect(attachmentImageGrant(reference)).toBeNull()
    expect(grantReference('a')).not.toBe(reference)
  })
})
