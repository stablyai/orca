// @vitest-environment happy-dom
// With a server picked in Settings, a key typed in Task sources reaches that server and no other computer.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store/index'
import { installWebPreloadApi } from '@/web/web-preload-api'
import { PickedIntegrationConnectionsProvider } from '../integrations/picked-integration-connections'
import { TasksPane } from './TasksPane'

const MADE_UP_KEY = 'made-up-key'
const SIGNED_IN = {
  connected: true,
  viewer: null,
  workspaces: [{ id: 'w', organizationName: 'Northwind', displayName: 'Mara' }]
}
const SIGNED_OUT = { connected: false, viewer: null }

type Server = { linear: () => unknown; offline?: boolean; writes?: string[] }
let servers: Record<string, Server>
let sent: string[]

beforeEach(() => {
  sent = []
  installWebPreloadApi()
  Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
  const local = (name: string, answer: unknown) => async () => {
    sent.push(`here ${name}`)
    return answer
  }
  const tracker = (name: string) => ({
    status: local(`${name}.status`, SIGNED_IN),
    connect: local(`${name}.connect`, { ok: true, viewer: null })
  })
  const call = async ({
    selector,
    method,
    params
  }: {
    selector: string
    method: string
    params?: { apiKey?: string }
  }) => {
    const server = servers[selector]
    sent.push([selector, method, params?.apiKey].filter(Boolean).join(' '))
    if (server.offline) {
      throw new Error('Host is offline')
    }
    const answers: Record<string, () => unknown> = {
      'status.get': () => createCompatibleRuntimeStatusResponse(selector).result,
      'settings.get': () => ({
        settings: { hostSettingWrites: server.writes ?? ['linear', 'jira'] }
      }),
      'linear.status': server.linear,
      'linear.connect': () => ({ ok: true, viewer: null }),
      'jira.status': () => SIGNED_OUT,
      'preflight.check': () => ({
        gh: { installed: true, authenticated: false },
        glab: { installed: false, authenticated: false }
      })
    }
    const result = await answers[method]()
    return { id: method, ok: true, result, _meta: { runtimeId: selector } }
  }
  for (const [name, methods] of Object.entries({
    linear: tracker('linear'),
    jira: tracker('jira'),
    runtimeEnvironments: { call }
  })) {
    Reflect.set(window.api, name, { ...Reflect.get(window.api, name), ...methods })
  }
  useAppStore.setState({ settings: getDefaultSettings('/home/me') })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const page = (environmentId: string) => {
  const pane = createElement(TasksPane, {
    settings: useAppStore.getState().settings!,
    updateSettings: () => {}
  })
  const picked = createElement(
    PickedIntegrationConnectionsProvider,
    {
      hostScope: { target: { kind: 'environment', environmentId }, available: true },
      active: true
    },
    pane
  )
  return createElement(
    TooltipProvider,
    null,
    createElement(ConfirmationDialogProvider, null, picked)
  )
}

/** The Linear row, opened. */
async function linearRow(): Promise<HTMLElement> {
  const toggle = screen.getByRole('button', { name: /(Show|Collapse) Linear setup steps/ })
  if (toggle.getAttribute('aria-expanded') === 'false') {
    fireEvent.click(toggle)
  }
  return document.getElementById(toggle.getAttribute('aria-controls')!)!
}
const addAccess = async () =>
  within(await linearRow()).findByRole<HTMLButtonElement>('button', { name: 'Add Linear access' })
async function openDialog(): Promise<HTMLElement> {
  const add = await addAccess()
  await waitFor(() => expect(add.disabled).toBe(false))
  fireEvent.click(add)
  return screen.findByRole('dialog')
}

it('sends a typed key to the picked server and not to this computer', async () => {
  servers = { build: { linear: () => SIGNED_OUT } }
  render(page('build'))
  const dialog = await openDialog()
  fireEvent.change(within(dialog).getByPlaceholderText('lin_api_...'), {
    target: { value: MADE_UP_KEY }
  })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add Linear access' }))
  await waitFor(() => expect(sent).toContain(`build linear.connect ${MADE_UP_KEY}`))
  expect(sent.filter((entry) => entry.startsWith('here'))).toEqual([])
})

it('drops the left server’s open dialog and late answer when the picker moves on', async () => {
  let answerLate = (_status: unknown): void => {}
  servers = {
    build: { linear: () => SIGNED_OUT },
    gpu: { linear: () => SIGNED_OUT }
  }
  const view = render(page('build'))
  await openDialog()
  servers.build.linear = () => new Promise((resolve) => (answerLate = resolve))
  view.rerender(page('gpu'))
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(async () => expect((await addAccess()).disabled).toBe(false))

  view.rerender(page('build'))
  await waitFor(() => expect(sent.filter((s) => s === 'build linear.status')).toHaveLength(2))
  view.rerender(page('gpu'))
  await waitFor(async () => expect((await addAccess()).disabled).toBe(false))
  await act(async () => answerLate(SIGNED_IN))
  expect((await linearRow()).textContent).not.toContain('Manage keys')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('offers only a retry while the picked server is offline', async () => {
  servers = { build: { linear: () => SIGNED_OUT, offline: true } }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  render(page('build'))
  const row = await linearRow()
  await within(row).findByRole('button', { name: 'Try again' })
  expect(row.textContent).toContain("Couldn't reach")
  expect(within(row).queryByRole('button', { name: 'Add Linear access' })).toBeNull()
  expect(sent.filter((entry) => entry.startsWith('here'))).toEqual([])
})

it('takes no key for a server too old to check who sends it', async () => {
  servers = { build: { linear: () => SIGNED_OUT, writes: [] } }
  render(page('build'))
  await waitFor(async () =>
    expect((await linearRow()).textContent).toContain('To change Linear access from here')
  )
  const add = await addAccess()
  fireEvent.click(add)
  expect(add.disabled).toBe(true)
  expect(screen.queryByRole('dialog')).toBeNull()
})
