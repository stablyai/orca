import { describe, expect, it } from 'vitest'
import type { JiraSite } from '../../../shared/jira/jira-types'
import { mapJiraIssue } from '../jira-issue-mapping'
import { jiraImageReference } from '../../../shared/jira/jira-attachment-image'
import { attachmentImageGrant, setAttachmentImageGrantListener } from './image-grants'
import { jiraAvatarImageSource } from './avatar-image-source'

const site: JiraSite = {
  id: 'site',
  siteUrl: 'https://jira.example.test/team',
  displayName: 'Jira',
  accountId: 'viewer',
  email: '',
  authType: 'server'
}

describe('Jira authenticated avatar URLs', () => {
  it('only mints a grant for a reference request and keeps the Data Center login out of the raw URL', () => {
    const original =
      'https://jira.example.test/team/secure/useravatar?ownerId=JIRAUSER12&avatarId=345'
    const assignee = { key: 'JIRAUSER12', name: 'sample+user', avatarUrls: { '48x48': original } }
    const issue = { fields: { assignee } }
    const issued: string[] = []
    setAttachmentImageGrantListener((grant) => issued.push(grant.reference))
    try {
      expect(JSON.stringify(mapJiraIssue(site, issue))).not.toContain('orca-jira-image:')
      expect(issued).toEqual([])
      const mapped = mapJiraIssue(site, issue, undefined, {}, 'reference').assignee
      expect(mapped?.avatarUrl).toBe(original)
      const reference = jiraImageReference(mapped?.avatarImageUrl)
      expect(issued).toEqual([reference])
      expect(attachmentImageGrant(reference!)?.meta).toMatchObject({
        kind: 'avatar',
        url: 'https://jira.example.test/team/secure/useravatar?ownerId=sample%2Buser&avatarId=345'
      })
    } finally {
      setAttachmentImageGrantListener(null)
    }
  })

  it('leaves Cloud and unrelated owner IDs unchanged', () => {
    const original =
      'https://jira.example.test/team/secure/useravatar?ownerId=JIRAUSER12&avatarId=345'
    expect(
      jiraAvatarImageSource({ ...site, authType: 'cloud' }, original, 'JIRAUSER12', 'sample')?.url
    ).toBe(original)
    expect(jiraAvatarImageSource(site, original, 'JIRAUSER13', 'sample')?.url).toBe(original)
  })

  it('grants the Jira-provided user avatar URL unchanged', () => {
    const original =
      'https://jira.example.test/team/secure/useravatar?ownerId=JIRAUSER12&avatarId=345'
    expect(jiraAvatarImageSource(site, original)).toEqual({
      kind: 'avatar',
      id: `avatar:${original}`,
      url: original
    })
  })

  it('does not issue image grants outside the site user-avatar route', () => {
    const foreign = [
      'https://login.example.test/team/secure/useravatar?avatarId=345',
      'https://jira.example.test/another/secure/useravatar?avatarId=345',
      'https://jira.example.test/team/rest/api/2/myself'
    ]
    expect(foreign.map((url) => jiraAvatarImageSource(site, url))).toEqual(foreign.map(() => null))
  })

  it('does not issue image grants for gateway sites', () => {
    const gatewaySite = { ...site, apiBaseUrl: 'https://api.atlassian.com/ex/jira/cloud-id' }
    const avatarUrl = 'https://jira.example.test/team/secure/useravatar?avatarId=345'
    expect(jiraAvatarImageSource(gatewaySite, avatarUrl)).toBeNull()
  })
})
