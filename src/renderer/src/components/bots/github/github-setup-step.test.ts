import { describe, expect, it } from 'vitest'
import { ConnectorGitHubState } from '../../../../../shared/connector-bot-github-contract'
import type { BotGitHubView } from '@/lib/bot-github-state'
import type { ConnectorConnectView } from '@/lib/connector-connect-state'
import { gitHubCardFace } from './bot-github-card-face'
import { gitHubInstallMessage } from './bot-github-copy'
import { botGitHubSetupStep } from './github-setup-step'

const IDLE: ConnectorConnectView = { status: 'idle' }

const BASE_STATE = {
  installUrl: 'https://connector.example.com/github/install',
  account: { userId: '701', login: 'alex-dev' },
  installations: [],
  defaultBotId: null
}

describe('GitHub IP allow list state and message', () => {
  it('parses blockedInstallations defensively and ignores unknown reasons', () => {
    const parsed = ConnectorGitHubState.parse({
      ...BASE_STATE,
      blockedInstallations: [
        { installationId: '900101', accountLogin: 'northwind-lab', reason: 'ip_allow_list' },
        { installationId: '900102', accountLogin: null, reason: 'future_reason' }
      ]
    })
    expect(parsed.blockedInstallations).toEqual([
      { installationId: '900101', accountLogin: 'northwind-lab', reason: 'ip_allow_list' }
    ])
  })

  it('marks the install step as IP-allow-list blocked with the org login when available', () => {
    const withOrg: BotGitHubView = {
      status: 'ready',
      github: ConnectorGitHubState.parse({
        ...BASE_STATE,
        blockedInstallations: [
          { installationId: '900101', accountLogin: 'northwind-lab', reason: 'ip_allow_list' }
        ]
      })
    }
    expect(botGitHubSetupStep(withOrg, IDLE, false)).toEqual({
      kind: 'install',
      login: 'alex-dev',
      installUrl: BASE_STATE.installUrl,
      requested: false,
      ipAllowListBlocked: true,
      ipAllowListOrg: 'northwind-lab'
    })

    const withoutOrg: BotGitHubView = {
      status: 'ready',
      github: ConnectorGitHubState.parse({
        ...BASE_STATE,
        blockedInstallations: [
          { installationId: '900102', accountLogin: null, reason: 'ip_allow_list' }
        ]
      })
    }
    expect(botGitHubSetupStep(withoutOrg, IDLE, false)).toMatchObject({
      kind: 'install',
      ipAllowListBlocked: true,
      ipAllowListOrg: null
    })

    const unblocked: BotGitHubView = {
      status: 'ready',
      github: ConnectorGitHubState.parse(BASE_STATE)
    }
    expect(botGitHubSetupStep(unblocked, IDLE, false)).toMatchObject({
      kind: 'install',
      ipAllowListBlocked: false,
      ipAllowListOrg: null
    })
  })

  it('shows the IP allow list message on the GitHub card face instead of not-installed copy', () => {
    const withOrg: BotGitHubView = {
      status: 'ready',
      github: ConnectorGitHubState.parse({
        ...BASE_STATE,
        blockedInstallations: [
          { installationId: '900101', accountLogin: 'northwind-lab', reason: 'ip_allow_list' }
        ]
      })
    }
    expect(gitHubCardFace(withOrg, null).description).toBe(
      'northwind-lab\'s IP allow list blocks Orca. In your GitHub organization settings, under IP allow list, turn on "Enable IP allow list configuration for installed GitHub Apps".'
    )

    const withoutOrg: BotGitHubView = {
      status: 'ready',
      github: ConnectorGitHubState.parse({
        ...BASE_STATE,
        blockedInstallations: [
          { installationId: '900102', accountLogin: null, reason: 'ip_allow_list' }
        ]
      })
    }
    expect(gitHubCardFace(withoutOrg, null).description).toBe(
      'Your organization\'s IP allow list blocks Orca. In your GitHub organization settings, under IP allow list, turn on "Enable IP allow list configuration for installed GitHub Apps".'
    )

    const unblocked: BotGitHubView = {
      status: 'ready',
      github: ConnectorGitHubState.parse(BASE_STATE)
    }
    expect(gitHubCardFace(unblocked, null).description).toBe(
      'Signed in as @alex-dev. Install the Orca app on the repositories it may work in.'
    )
  })

  it('replaces the setup dialog not-installed message when IP-allow-list blocked', () => {
    expect(
      gitHubInstallMessage({
        requested: false,
        ipAllowListBlocked: true,
        ipAllowListOrg: 'northwind-lab'
      })
    ).toBe(
      'northwind-lab\'s IP allow list blocks Orca. In your GitHub organization settings, under IP allow list, turn on "Enable IP allow list configuration for installed GitHub Apps".'
    )
    expect(
      gitHubInstallMessage({
        requested: false,
        ipAllowListBlocked: true,
        ipAllowListOrg: null
      })
    ).toBe(
      'Your organization\'s IP allow list blocks Orca. In your GitHub organization settings, under IP allow list, turn on "Enable IP allow list configuration for installed GitHub Apps".'
    )
    expect(
      gitHubInstallMessage({
        requested: false,
        ipAllowListBlocked: false,
        ipAllowListOrg: null
      })
    ).toBe('The Orca app is not on any of your repositories yet.')
  })
})
