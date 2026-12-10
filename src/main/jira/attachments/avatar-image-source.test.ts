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
  it('uses the login name for Jira DC without replacing the Jira site or the avatar ID', () => {
    const original =
      'https://jira.example.test/team/secure/useravatar?ownerId=JIRAUSER12&avatarId=345'
    const source = jiraAvatarImageSource(site, original, 'vera&avatarId=999')
    expect(source?.urls).toEqual([
      'https://jira.example.test/team/secure/useravatar?ownerId=vera%26avatarId%3D999&avatarId=345',
      original
    ])
  })

  it('does not issue image grants for URLs outside the configured user-avatar routes', () => {
    const foreign = [
      'https://login.example.test/team/secure/useravatar?avatarId=345',
      'https://jira.example.test/another/secure/useravatar?avatarId=345',
      'https://jira.example.test/team/rest/api/2/myself',
      'https://jira.example.test/team/secure/viewavatar?avatarType=project&avatarId=345',
      'https://jira.example.test/team/secure/useravatar?avatarId=345&redirect=https://login.example.test',
      'https://jira.example.test/team/secure/useravatar?avatarId=345&avatarId=999',
      'https://jira.example.test/team/rest/api/2/universal_avatar/view/type/user/owner/%2Fmyself',
      'https://user@jira.example.test/team/secure/useravatar?avatarId=345'
    ]
    expect(foreign.map((url) => jiraAvatarImageSource(site, url))).toEqual(foreign.map(() => null))
  })
})
