import { describe, expect, it } from 'vitest'
import {
  ambiguousGiteaRepositoryNames,
  giteaRepositoryServerLabel
} from './gitea-account-repository-labels'

function repository(fullName: string, cloneUrl: string) {
  return { fullName, cloneUrl, description: null, isPrivate: false }
}

describe('Gitea account repository labels', () => {
  it('names the installation of a clone URL, subpath included', () => {
    expect(
      giteaRepositoryServerLabel(
        repository('team/app', 'https://git.example.com/forge/team/app.git')
      )
    ).toBe('git.example.com/forge')
    expect(
      giteaRepositoryServerLabel(repository('team/app', 'http://gitea.lan:3000/team/app.git'))
    ).toBe('gitea.lan:3000')
  })

  it('marks only names that several servers list', () => {
    const names = ambiguousGiteaRepositoryNames([
      repository('team/app', 'https://one.example/team/app.git'),
      repository('Team/App', 'https://two.example/Team/App.git'),
      repository('team/other', 'https://one.example/team/other.git')
    ])
    expect([...names]).toEqual(['team/app'])
  })
})
