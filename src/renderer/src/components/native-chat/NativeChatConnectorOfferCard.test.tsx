// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import { refreshBotGitHub } from '@/lib/bot-github-state'
import { refreshBotSlack } from '@/lib/bot-slack-state'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import type { ConnectorGitHubState } from '../../../../shared/connector-bot-github-contract'
import type { ConnectorBotSlackStateResponse } from '../../../../shared/connector-bot-slack-contract'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { NativeChatConnectorOfferCard } from './NativeChatConnectorOfferCard'

const connectedBot: Bot = {
  id: 'agent-1',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'fw-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: { appId: 'A_ACME', teamId: 'T_ACME' },
  slackApps: [{ appId: 'A_ACME', teamId: 'T_ACME' }],
  linear: { workspaceId: 'L_ACME', workspaceName: 'Acme Inc', urlKey: 'acme' },
  linearWorkspaces: [{ workspaceId: 'L_ACME', workspaceName: 'Acme Inc', urlKey: 'acme' }],
  github: {},
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

const signedIn: OrcaProfileAuthStatus = {
  state: 'connected',
  configured: true,
  activeProfileId: 'local',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'profile-1',
    userId: 'user-1',
    email: 'owner@example.test',
    linkedAt: 1
  }
}

const slackInstalled: ConnectorBotSlackStateResponse = {
  state: 'installed',
  teamId: 'T_ACME',
  appId: 'A_ACME',
  botUserId: 'U_BOT',
  installerUserId: 'U_OWNER',
  teamName: 'Acme',
  teams: [
    {
      state: 'installed',
      teamId: 'T_ACME',
      appId: 'A_ACME',
      botUserId: 'U_BOT',
      installerUserId: 'U_OWNER',
      teamName: 'Acme'
    }
  ]
}

function githubState(orgs: string[]): ConnectorGitHubState {
  return {
    installUrl: 'https://github.com/apps/orca-ide/installations/new',
    account: { userId: '42', login: 'octocat' },
    installations: orgs.map((org, index) => ({
      installationId: String(index + 1),
      accountLogin: org,
      repositories: null
    })),
    defaultBotId: null
  }
}

function stubApi(orgs: string[]): void {
  const api = withBotConnectorRuntime({
    botSlack: {
      state: async () => ({ ok: true, value: slackInstalled }),
      members: async () => ({ ok: true, value: { members: [], complete: true } })
    },
    botGitHub: {
      state: async () => ({ ok: true, value: githubState(orgs) })
    },
    runtime: {
      call: async ({ method }: { method: string }) =>
        method === 'bots.list'
          ? { ok: true, result: { bots: [connectedBot] } }
          : { ok: false, error: { code: 'runtime_error', message: `unhandled ${method}` } }
    }
  })
  vi.stubGlobal('api', api)
}

beforeEach(() => {
  useAppStore.setState({ orcaProfileAuthStatus: signedIn })
  publishBots([connectedBot])
})

afterEach(() => {
  cleanup()
  publishBots([])
  useAppStore.setState({ orcaProfileAuthStatus: null })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('resolves persisted Slack and Linear cards with legacy workspace names, while keeping GitHub scoped by org', async () => {
  stubApi(['acme-org'])
  await Promise.all([refreshBotSlack(connectedBot), refreshBotGitHub(connectedBot.hostId)])

  // Legacy Slack journal card with a subdomain workspace name resolves to Connected.
  const slackCard = render(
    <NativeChatConnectorOfferCard
      offer={{ botId: connectedBot.id, source: 'slack', workspace: 'acmegroup' }}
      messageId="msg-slack-legacy"
      fallback=""
    />
  )
  await waitFor(() => {
    expect(slackCard.getByText('Slack')).toBeTruthy()
    expect(slackCard.queryByText('Slack · acmegroup')).toBeNull()
    expect(slackCard.getByText('Connected')).toBeTruthy()
    expect(slackCard.getByText('Connected in Acme')).toBeTruthy()
    expect(slackCard.getByRole('button', { name: 'Add another workspace' })).toBeTruthy()
    expect(slackCard.queryByRole('button', { name: 'Add workspace' })).toBeNull()
  })
  slackCard.unmount()

  // Legacy Linear journal card with a urlKey/workspace name resolves the same way.
  const linearCard = render(
    <NativeChatConnectorOfferCard
      offer={{ botId: connectedBot.id, source: 'linear', workspace: 'acme' }}
      messageId="msg-linear-legacy"
      fallback=""
    />
  )
  await waitFor(() => {
    expect(linearCard.getByText('Linear')).toBeTruthy()
    expect(linearCard.queryByText('Linear · acme')).toBeNull()
    expect(linearCard.getByText('Connected')).toBeTruthy()
    expect(linearCard.getByText('Connected in Acme Inc')).toBeTruthy()
    expect(linearCard.getByRole('button', { name: 'Add another workspace' })).toBeTruthy()
    expect(linearCard.queryByRole('button', { name: 'Add workspace' })).toBeNull()
  })
  linearCard.unmount()

  // GitHub scoped card stays open until the named org is installed.
  const githubPending = render(
    <NativeChatConnectorOfferCard
      offer={{ botId: connectedBot.id, source: 'github', workspace: 'other-org' }}
      messageId="msg-github-scoped"
      fallback=""
    />
  )
  await waitFor(() => {
    expect(githubPending.getByText('GitHub · other-org')).toBeTruthy()
    expect(githubPending.queryByText('Connected')).toBeNull()
    expect(githubPending.getByRole('button', { name: 'Add org' })).toBeTruthy()
  })
  githubPending.unmount()

  stubApi(['acme-org', 'other-org'])
  await refreshBotGitHub(connectedBot.hostId)
  const githubConnected = render(
    <NativeChatConnectorOfferCard
      offer={{ botId: connectedBot.id, source: 'github', workspace: 'other-org' }}
      messageId="msg-github-scoped"
      fallback=""
    />
  )
  await waitFor(() => {
    expect(githubConnected.getByText('GitHub · other-org')).toBeTruthy()
    expect(githubConnected.getByText('Connected')).toBeTruthy()
    expect(
      githubConnected.getByRole('button', { name: 'Add repositories or organizations' })
    ).toBeTruthy()
  })
})
