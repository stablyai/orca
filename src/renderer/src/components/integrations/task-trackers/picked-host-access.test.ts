// @vitest-environment happy-dom
// A credential typed for one server must not reach another computer, and an answer from before a reconnect or a hidden page must not stand in for a new one.
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { PickedIntegrationConnections } from '@/components/settings/page/settings-lazy-section-groups'
import { TooltipProvider } from '@/components/ui/tooltip'
import { resolveSettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { installWebPreloadApi } from '@/web/web-preload-api'
import { JiraIntegrationCard } from './jira-integration-card'
import { LinearIntegrationCard } from './linear-integration-card'
import {
  usePickedHostJiraConnection,
  usePickedHostLinearConnection
} from './task-tracker-host-adapters'

type Scope = ReturnType<typeof resolveSettingsHostScope>
const SIGNED_IN = { connected: true, viewer: null, workspaces: [] }
const SIGNED_OUT = { connected: false, viewer: null }
const SERVERS = ['build', 'gpu']

/** Every request that left the page: where to, what, and what it carried. */
let sent: { to: string; method: string; carried: string }[]
let linearStatus: () => unknown
let answers: Record<string, () => unknown>

beforeEach(() => {
  sent = []
  linearStatus = () => SIGNED_OUT
  installWebPreloadApi()
  Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
  answers = {
    'status.get': () => createCompatibleRuntimeStatusResponse().result,
    'settings.get': () => ({ settings: { hostSettingWrites: ['linear', 'jira'] } }),
    'linear.status': () => linearStatus(),
    'linear.connect': () => ({ ok: false, error: 'refused' }),
    'jira.status': () => SIGNED_OUT,
    'jira.connect': () => ({ ok: false, error: 'refused' })
  }
  const answer = async (to: string, method: string, params?: unknown) => {
    sent.push({ to, method, carried: JSON.stringify(params ?? null) })
    return answers[method]?.()
  }
  const here = (name: string) => ({
    status: () => answer('here', `${name}.status`),
    connect: (params: unknown) => answer('here', `${name}.connect`, params)
  })
  const call = async (request: { selector: string; method: string; params?: unknown }) => ({
    id: request.method,
    ok: true,
    result: await answer(request.selector, request.method, request.params),
    _meta: { runtimeId: request.selector }
  })
  for (const [name, methods] of Object.entries({
    linear: here('linear'),
    jira: here('jira'),
    runtimeEnvironments: { call }
  })) {
    Reflect.set(window.api, name, { ...Reflect.get(window.api, name), ...methods })
  }
  useAppStore.setState({
    runtimeEnvironments: SERVERS.map((id) => ({
      id,
      name: id,
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      runtimeId: null,
      preferredEndpointId: '',
      endpoints: []
    }))
  })
  setDefaultHost('build')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function setDefaultHost(activeRuntimeEnvironmentId: string): void {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/me'), activeRuntimeEnvironmentId }
  })
}

/** Settings with nothing picked follows the default host. */
function useDefaultScope() {
  const defaultEnvironmentId = useAppStore((s) => s.settings?.activeRuntimeEnvironmentId)
  return resolveSettingsHostScope({
    choice: null,
    defaultEnvironmentId,
    savedEnvironmentIds: SERVERS,
    catalogHydrated: true
  })
}

const serverScope = (environmentId: string) => ({
  target: { kind: 'environment' as const, environmentId },
  available: true
})

it.each([
  [
    'linear',
    'Add Linear access',
    (hostScope: Scope) => createElement(LinearIntegrationCard, { hostScope })
  ],
  ['jira', 'Connect Jira', (hostScope: Scope) => createElement(JiraIntegrationCard, { hostScope })]
] as const)(
  'sends a typed %s key to the server it was typed for, also when the default changes underneath',
  async (_name, openLabel, card) => {
    const Page = () =>
      createElement(
        TooltipProvider,
        null,
        createElement(ConfirmationDialogProvider, null, card(useDefaultScope()))
      )
    // The open page also keeps the app's own copy of the default host's access read.
    await act(async () => {
      await appStoreActions.checkLinearConnection()
      await appStoreActions.checkJiraConnection()
    })
    render(createElement(Page))
    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: openLabel }))
      expect(screen.queryByRole('dialog')).not.toBeNull()
    })
    const type = (key: string): void => {
      for (const input of screen.getByRole('dialog').querySelectorAll('input')) {
        fireEvent.change(input, { target: { value: key } })
      }
    }
    const submit = async (): Promise<void> => {
      const dialog = screen.queryByRole('dialog')
      const form = dialog?.querySelector('form')
      await act(async () => {
        if (form) {
          fireEvent.submit(form)
        } else if (dialog) {
          fireEvent.keyDown(dialog.querySelector('input')!, { key: 'Enter' })
        }
      })
    }
    const destinations = (key: string) =>
      sent.filter((request) => request.carried.includes(key)).map((request) => request.to)

    type('made-up-key-one')
    await submit()
    await waitFor(() => expect(destinations('made-up-key-one')).toEqual(['build']))

    // The refused key leaves the dialog open with a second one typed.
    type('made-up-key-two')
    act(() => setDefaultHost('gpu'))
    await submit()
    await waitFor(() => expect(sent.some((request) => request.to === 'gpu')).toBe(true))
    expect(destinations('made-up-key-two')).toEqual([])
  }
)

it('asks again after a reconnect instead of showing the access from before it', async () => {
  const contact = (reachable: boolean): void =>
    act(() =>
      useAppStore.getState().setRuntimeEnvironmentStatus('build', {
        status: reachable ? createCompatibleRuntimeStatusResponse('build').result : null,
        checkedAt: 1
      })
    )
  linearStatus = () => SIGNED_IN
  contact(true)
  const scope = serverScope('build')
  const { result } = renderHook(() => usePickedHostLinearConnection(scope))
  await waitFor(() => expect(result.current.connected).toBe(true))

  linearStatus = () => SIGNED_OUT
  contact(false)
  expect(result.current.connected).toBe(false)
  contact(true)
  expect(result.current.connected).toBe(false)
  await waitFor(() => expect(result.current.checking).toBe(false))
  expect(result.current.connected).toBe(false)
})

it('asks no server while the page that shows the answers is not open', async () => {
  const page = (openPage: string, server: string) =>
    createElement(PickedIntegrationConnections, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the component reads only these fields of the page context.
      context: {
        model: { settingsHostScope: serverScope(server) },
        navigation: { activePageSectionIds: [openPage] },
        // Both pages were visited before, so both are still mounted.
        view: { isSectionMounted: () => true }
      } as never
    })
  const asked = (server: string) =>
    sent.filter((request) => request.to === server && request.method === 'linear.status').length
  const view = render(page('tasks', 'build'))
  await waitFor(() => expect(asked('build')).toBeGreaterThan(0))

  sent = []
  view.rerender(page('general', 'build'))
  view.rerender(page('general', 'gpu'))
  await act(async () => {})
  expect(sent).toEqual([])

  view.rerender(page('tasks', 'gpu'))
  await waitFor(() => expect(asked('gpu')).toBe(1))
})

const usePickedTrackers = (scope: Scope) => ({
  linear: usePickedHostLinearConnection(scope),
  jira: usePickedHostJiraConnection(scope)
})
const jiraKey = {
  siteUrl: 'https://made-up.example',
  email: 'me@made-up.example',
  apiToken: 'made-up-key'
}

it.each([
  ['the default on a version before the list', 'build', '1.4.290', ['linear', 'jira']],
  ['the default on the first version that lists Linear', 'build', '1.4.291', ['jira']],
  ['the default on the first version that lists Jira', 'build', '1.4.295', []],
  ['the default on an unknown version', 'build', undefined, []],
  ['another server on a version before the list', 'gpu', '1.4.290', []]
] as const)(
  'sends a key to a server that does not list its writes only when it is %s',
  async (_case, server, appVersion, taken) => {
    answers['settings.get'] = () => ({ settings: {} })
    const status = { ...createCompatibleRuntimeStatusResponse(server).result, appVersion }
    act(() => useAppStore.getState().setRuntimeEnvironmentStatus(server, { status, checkedAt: 1 }))
    const scope = serverScope(server)
    const { result } = renderHook(() => usePickedTrackers(scope))
    await waitFor(() => expect(result.current.linear.checking).toBe(false))
    await waitFor(() => expect(result.current.jira.checking).toBe(false))
    await act(async () => {
      await result.current.linear.dialogHost?.connect('made-up-key')
      await result.current.jira.dialogHost?.connect(jiraKey)
    })
    expect(sent.filter((request) => request.carried.includes('made-up-key'))).toEqual(
      taken.map((name) => expect.objectContaining({ to: server, method: `${name}.connect` }))
    )
  }
)

it('forgets a removed account of the default server when the read after it fails', async () => {
  const account = { id: 'acme', siteUrl: 'https://made-up.example', displayName: 'Me' }
  linearStatus = () => ({ ...SIGNED_IN, workspaces: [account], activeWorkspaceId: 'acme' })
  answers['jira.status'] = () => ({ ...SIGNED_IN, sites: [account], activeSiteId: 'acme' })
  await act(async () => {
    await appStoreActions.checkLinearConnection()
    await appStoreActions.checkJiraConnection()
  })
  const scope = serverScope('build')
  const { result } = renderHook(() => usePickedTrackers(scope))
  await waitFor(() => expect(result.current.linear.connected).toBe(true))
  await waitFor(() => expect(result.current.jira.connected).toBe(true))
  expect(useAppStore.getState().linearStatus.connected).toBe(true)
  expect(useAppStore.getState().jiraStatus.connected).toBe(true)

  const fail = () => {
    throw new Error('offline')
  }
  linearStatus = fail
  answers['jira.status'] = fail
  await act(async () => {
    await result.current.linear.disconnect('acme')
    await result.current.jira.disconnect('acme')
  })
  expect(useAppStore.getState().linearStatus).toMatchObject({ connected: false, workspaces: [] })
  expect(useAppStore.getState().jiraStatus).toMatchObject({ connected: false, sites: [] })
})
