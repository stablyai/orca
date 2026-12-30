import { describe, expect, it } from 'vitest'
import {
  parseGitHubProjectInput,
  toMobileGitHubProjectSettingsWrite,
  type GitHubProjectSettings
} from './github-project-reference'

describe('parseGitHubProjectInput', () => {
  it('preserves GitHub Enterprise hosts and view numbers', () => {
    expect(
      parseGitHubProjectInput('https://GitHub.Acme-Corp.com:8443/orgs/Acme/projects/42/views/7')
    ).toEqual({
      owner: 'Acme',
      number: 42,
      host: 'github.acme-corp.com:8443',
      viewNumber: 7
    })
  })

  it('accepts Enterprise Managed User owners (`_<shortcode>` suffix)', () => {
    expect(parseGitHubProjectInput('octocat_acme/1')).toEqual({ owner: 'octocat_acme', number: 1 })
    expect(parseGitHubProjectInput('https://github.com/users/octocat_acme/projects/1')).toEqual({
      owner: 'octocat_acme',
      number: 1,
      host: 'github.com'
    })
    expect(parseGitHubProjectInput('_acme/1')).toBeNull()
    expect(parseGitHubProjectInput('https://github.com/orgs/_acme/projects/1')).toBeNull()
  })

  it('rejects credentials, invalid routes, and unsafe integers', () => {
    for (const input of [
      'https://user:token@github.acme.test/orgs/acme/projects/1',
      'https://github.acme.test/acme/projects/1',
      'https://github.acme.test/orgs/acme/projects/1/files',
      'https://github.acme.test/orgs/acme/projects/9007199254740992',
      'https://github.acme.test/orgs/acme/projects/1/views/0'
    ]) {
      expect(parseGitHubProjectInput(input)).toBeNull()
    }
  })
})

describe('toMobileGitHubProjectSettingsWrite', () => {
  it('omits viewOrderByProject from host RPC writes while leaving local settings untouched', () => {
    const localSettings: GitHubProjectSettings = {
      pinned: [{ owner: 'stablyai', ownerType: 'organization', number: 1 }],
      recent: [
        {
          owner: 'stablyai',
          ownerType: 'organization',
          number: 1,
          lastOpenedAt: '2026-12-30T12:00:00Z'
        }
      ],
      lastViewByProject: { 'organization:stablyai:1': { viewId: 'PVTV_3' } },
      viewOrderByProject: { 'organization:stablyai:1': ['PVTV_3', 'PVTV_1'] },
      activeProject: { owner: 'stablyai', ownerType: 'organization', number: 1 }
    }

    const rpcPayload = toMobileGitHubProjectSettingsWrite(localSettings)

    expect('viewOrderByProject' in rpcPayload).toBe(false)
    expect(rpcPayload).toEqual({
      pinned: localSettings.pinned,
      recent: localSettings.recent,
      lastViewByProject: localSettings.lastViewByProject,
      activeProject: localSettings.activeProject
    })
    // Local mobile settings keep hydrated tab order for the mobile view picker.
    expect(localSettings.viewOrderByProject).toEqual({
      'organization:stablyai:1': ['PVTV_3', 'PVTV_1']
    })
  })
})
