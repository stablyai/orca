import { describe, expect, it } from 'vitest'
import type { JiraSite } from '../../../shared/jira/jira-types'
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
