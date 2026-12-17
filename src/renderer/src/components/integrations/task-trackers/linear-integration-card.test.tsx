// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { IntegrationsPane } from '@/components/settings/integrations/IntegrationsPane'
import { ConnectIntegrationsList } from '@/components/feature-wall/setup/integrations/ConnectIntegrationsList'
import type { SettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store'
import { LinearIntegrationCard } from './linear-integration-card'

type HostCall = {
  environmentId: string
  method: string
  expectedEnvironmentPairingRevision?: number
}

const { skillRowMounts, hostCall } = vi.hoisted(() => ({
  skillRowMounts: vi.fn(),
  hostCall: vi.fn<(call: HostCall) => Promise<unknown>>()
}))

// The skill row asks its host for an install plan each time it mounts.
vi.mock('../../skills/setup/linear-agent-skill-install-cta', () => ({
  LinearAgentSkillInstallCta: () => {
    useEffect(() => void skillRowMounts(), [])
    return null
  }
}))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: async () => null
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: (call: HostCall) => hostCall(call)
}))

const originalApi = window.api
const environmentId = 'host-picked'
const pickedScope: SettingsHostScope = {
  target: { kind: 'environment', environmentId },
  available: true
}
const localLinear = {
  organizationId: 'l-org',
  organizationName: 'Local Linear Org',
  displayName: 'Local User',
  email: null
}
const localJira = { accountId: 'l-acc', displayName: 'Local Jira', email: null }
const pickedLinear = {
  id: 'p-ws',
  organizationId: 'p-org',
  organizationName: 'Picked Linear Org',
  displayName: 'Alex Rivera',
  email: null
}
const pickedJira = {
  id: 'p-site',
  siteUrl: 'https://picked.atlassian.net',
  email: 'alex@picked.example',
  displayName: 'Picked Jira Site',
  accountId: 'p-acc',
  authType: 'cloud' as const
}
const rtStatus = {
  runtimeId: 'rt-picked',
  rendererGraphEpoch: 1,
  graphStatus: 'ready' as const,
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}

function seedRemoteEnvironment(): void {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/test'), activeRuntimeEnvironmentId: null },
    runtimeEnvironments: [
      {
        id: environmentId,
        name: 'build-box',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: 'rt-picked',
        preferredEndpointId: 'ep-1',
        endpoints: []
      }
    ],
    runtimeEnvironmentCatalogHydrated: true,
    linearStatus: {
      connected: true,
      viewer: localLinear,
      workspaces: [{ id: 'l-ws', ...localLinear }]
    },
    linearStatusChecked: true,
    linearStatusContextKey: 'local#0',
    jiraStatus: {
      connected: true,
      viewer: localJira,
      sites: [
        {
          id: 'l-site',
          siteUrl: 'https://local.atlassian.net',
          email: '',
          displayName: 'Local Jira',
          accountId: 'l-acc',
          authType: 'cloud'
        }
      ]
    },
    jiraStatusChecked: true,
    jiraStatusContextKey: 'local#0'
  })
  useAppStore.getState().setRuntimeEnvironmentStatus(environmentId, {
    status: rtStatus,
    checkedAt: 1,
    snapshot: {
      environmentId,
      pairingRevision: 11,
      sequence: 1,
      checkedAt: 1,
      status: rtStatus,
      verification: 'verified',
      transport: 'ready'
    }
  })
  replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1, pairingRevision: 11 }])
}

beforeEach(() => {
  skillRowMounts.mockClear()
  hostCall.mockReset().mockImplementation(() => new Promise(() => {}))
})

afterEach(() => {
  cleanup()
  window.api = originalApi
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('keeps the card mounted when the Host menu crosses between the default host and another', () => {
  vi.stubGlobal('api', { linear: { status: () => new Promise(() => {}) } })
  // @ts-expect-error -- happy-dom's window is the global the card reads `window.api` from.
  window.api = { linear: { status: () => new Promise(() => {}) } }
  useAppStore.setState({
    settings: { ...getDefaultSettings('/test'), activeRuntimeEnvironmentId: null }
  })
  const other = {
    target: { kind: 'environment', environmentId: 'host-a' },
    available: true
  } as const
  const card = render(
    <LinearIntegrationCard hostScope={{ target: { kind: 'local' }, available: true }} />
  )
  card.rerender(<LinearIntegrationCard hostScope={other} />)
  card.rerender(
    <LinearIntegrationCard hostScope={{ target: { kind: 'local' }, available: true }} />
  )
  expect(skillRowMounts).toHaveBeenCalledTimes(1)
})

it('reads and writes the picked server instead of the local default host across Linear and Jira cards', async () => {
  seedRemoteEnvironment()
  const localLinearConnect = vi.fn(async () => ({ ok: true as const, viewer: localLinear }))
  const localLinearDisconnect = vi.fn(async () => {})
  const localJiraConnect = vi.fn(async () => ({ ok: true as const, viewer: localJira }))
  const localJiraDisconnect = vi.fn(async () => {})
  useAppStore.setState({
    connectLinear: localLinearConnect,
    disconnectLinearWorkspace: localLinearDisconnect,
    checkLinearConnection: vi.fn(async () => {}),
    connectJira: localJiraConnect,
    disconnectJira: localJiraDisconnect,
    checkJiraConnection: vi.fn(async () => {})
  })
  let jiraSites = [pickedJira]
  const pickedJiraViewer = {
    accountId: pickedJira.accountId,
    displayName: pickedJira.displayName,
    email: pickedJira.email
  }
  const responses: Record<string, () => unknown> = {
    'preflight.check': () => ({
      git: { installed: true },
      gh: { installed: true, authenticated: true },
      glab: { installed: false, authenticated: false },
      bitbucket: { configured: false, authenticated: false },
      azureDevOps: { configured: false, authenticated: false },
      gitea: { configured: false, authenticated: false }
    }),
    'settings.get': () => ({ settings: { hostSettingWrites: ['linear', 'jira'] } }),
    'linear.status': () => ({ connected: true, viewer: pickedLinear, workspaces: [pickedLinear] }),
    'linear.connect': () => ({ ok: true, viewer: pickedLinear, workspace: pickedLinear }),
    'linear.disconnect': () => ({ ok: true }),
    'jira.status': () => ({
      connected: jiraSites.length > 0,
      viewer: jiraSites[0] ? pickedJiraViewer : null,
      sites: jiraSites,
      supportsScopedTokens: true
    }),
    'jira.connect': () => {
      jiraSites = [pickedJira]
      return { ok: true, viewer: pickedJiraViewer }
    },
    'jira.disconnect': () => {
      jiraSites = []
      return { ok: true }
    },
    'bitbucket.status': () => ({ configured: false, source: 'none', account: null })
  }
  hostCall.mockImplementation(async ({ method }: HostCall) => ({
    ok: true,
    result: responses[method]()
  }))

  render(
    <TooltipProvider>
      <IntegrationsPane hostScope={pickedScope} />
    </TooltipProvider>
  )

  const linear = document.getElementById('integrations-linear')!
  fireEvent.click(within(linear).getByRole('button', { name: /Linear/ }))
  await within(linear).findByText('Picked Linear Org')
  expect(screen.queryByText('Local Linear Org')).toBeNull()
  expect(within(linear).queryByText(/Account scope/i)).toBeNull()
  fireEvent.click(within(linear).getByRole('button', { name: 'Add workspace access' }))
  fireEvent.change(await screen.findByPlaceholderText(/lin_api_/i), {
    target: { value: 'lin_api_picked_token' }
  })
  fireEvent.click(screen.getByRole('button', { name: 'Add Linear access' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await act(async () => {
    fireEvent.click(within(linear).getByRole('button', { name: 'Disconnect Picked Linear Org' }))
  })

  const jira = document.getElementById('integrations-jira')!
  fireEvent.click(within(jira).getByRole('button', { name: /Jira/ }))
  await within(jira).findByText('Picked Jira Site')
  expect(screen.queryByText('Local Jira')).toBeNull()
  expect(within(jira).queryByText(/Account scope/i)).toBeNull()
  fireEvent.click(within(jira).getByRole('button', { name: 'Add Jira site' }))
  fireEvent.change(await screen.findByPlaceholderText(/atlassian\.net/i), {
    target: { value: 'https://picked.atlassian.net' }
  })
  fireEvent.change(screen.getByLabelText(/API token/i), { target: { value: 'jira-picked-token' } })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Connect' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await act(async () => {
    fireEvent.click(within(jira).getByRole('button', { name: 'Disconnect Picked Jira Site' }))
  })

  for (const method of ['linear.connect', 'linear.disconnect', 'jira.connect', 'jira.disconnect']) {
    expect(hostCall).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId, method, expectedEnvironmentPairingRevision: 11 })
    )
  }
  expect(localLinearConnect).not.toHaveBeenCalled()
  expect(localLinearDisconnect).not.toHaveBeenCalled()
  expect(localJiraConnect).not.toHaveBeenCalled()
  expect(localJiraDisconnect).not.toHaveBeenCalled()
})

it('shows the Host menu in Getting started only when a server is saved, reflects picked-host tasks in Step 2, and omits the menu when Settings owns the scope', async () => {
  seedRemoteEnvironment()
  hostCall.mockImplementation(async ({ method }: HostCall) => {
    if (method === 'settings.get') {
      return { ok: true, result: { settings: { hostSettingWrites: ['linear', 'jira'] } } }
    }
    if (method === 'preflight.check') {
      return {
        ok: true,
        result: {
          git: { installed: true },
          gh: { installed: true, authenticated: true },
          glab: { installed: false, authenticated: false },
          bitbucket: { configured: false, authenticated: false },
          azureDevOps: { configured: false, authenticated: false },
          gitea: { configured: false, authenticated: false }
        }
      }
    }
    if (method === 'linear.status') {
      return {
        ok: true,
        result: { connected: true, viewer: pickedLinear, workspaces: [pickedLinear] }
      }
    }
    if (method === 'jira.status') {
      return { ok: true, result: { connected: false, viewer: null } }
    }
    return { ok: true, result: { configured: false, source: 'none', account: null } }
  })

  const { rerender } = render(
    <TooltipProvider>
      <ConnectIntegrationsList />
    </TooltipProvider>
  )
  expect(screen.getByRole('combobox', { name: 'Host' })).toBeTruthy()
  expect(screen.queryByText(/Account scope/i)).toBeNull()
  expect(screen.queryByRole('button', { name: /Open Remote Servers/i })).toBeNull()

  rerender(
    <TooltipProvider>
      <ConnectIntegrationsList hostScope={pickedScope} />
    </TooltipProvider>
  )
  expect(screen.queryByRole('combobox', { name: 'Host' })).toBeNull()
  await screen.findByText((_, el) => el?.textContent === 'Linear and GitHub connected for tasks')
  expect(hostCall.mock.calls.filter(([c]) => c.method === 'linear.status')).toHaveLength(1)

  act(() => useAppStore.setState({ runtimeEnvironments: [] }))
  rerender(
    <TooltipProvider>
      <ConnectIntegrationsList />
    </TooltipProvider>
  )
  expect(screen.queryByRole('combobox', { name: 'Host' })).toBeNull()
})
