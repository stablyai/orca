// A Slack run link opened on the phone, against the fake Sandbox Control gateway: real React Query
// hooks, the real gateway client and C1 parsing, with React Native and navigation stubbed out.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUN } from '../../../src/shared/cloud-bots/cloud-bots-wire-fixture-samples'
import { createFakeCloudBotsGateway } from '../../../src/shared/cloud-bots-gateway/cloud-bots-gateway-fake.test-fixture'

const gatewayRef = vi.hoisted(() => {
  const ref: { current: null | { fetch: typeof fetch } } = { current: null }
  return ref
})
const enrolled = vi.hoisted(() => ({ current: true }))
const replace = vi.hoisted(() => vi.fn())

vi.mock('expo-router', () => ({ useRouter: () => ({ replace, back: vi.fn() }) }))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'light' }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../settings/settings-screen-frame', () => ({
  SettingsScreen: (props: { title: string; children: ReactNode }) =>
    createElement('SettingsScreen', { title: props.title }, props.children),
  SettingsSection: (props: Record<string, unknown>) => createElement('SettingsSection', props),
  SettingsEmptyRow: 'SettingsEmptyRow'
}))
vi.mock('../cloud/use-cloud-workspaces', () => ({
  useCloudEnrollment: () => (enrolled.current ? { deviceSessionId: 'ds_phone' } : null),
  useScreenFocused: () => true
}))
vi.mock('../cloud/cloud-session', () => ({
  loadCloudControlPlane: async () =>
    enrolled.current
      ? {
          baseUrl: 'https://api.orca.test',
          token: () => 'device-token',
          fetch: gatewayRef.current!.fetch
        }
      : null,
  useCloudHostRemoval: () => ({}),
  forgetAllCloudAccess: vi.fn(async () => undefined)
}))

import { CloudBotRunLinkScreen } from './CloudBotRunLinkScreen'
import { runLinkTokenOf } from './cloud-bots-run-link'

const TOKEN = 'AbCdEfGhIjKlMnOpQrSt_-'
const LINK_PATH = `/v1/team/cloud-bots/links/${TOKEN}`
const mounted: ReactTestRenderer[] = []

function useGateway(options: Parameters<typeof createFakeCloudBotsGateway>[0] = {}) {
  const gateway = createFakeCloudBotsGateway(options)
  gatewayRef.current = gateway
  return gateway
}

async function render(token: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    mounted.push(
      create(
        createElement(
          QueryClientProvider,
          { client },
          createElement(CloudBotRunLinkScreen, { token })
        )
      )
    )
  })
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  return mounted.at(-1)!.root
}

const line = (root: ReactTestInstance) =>
  root
    .findAll((node) => String(node.type) === 'SettingsEmptyRow')
    .flatMap((node) => node.children.filter((child): child is string => typeof child === 'string'))
    .join('')

const UNKNOWN = 'You don’t have access to this run, or it no longer exists.'

beforeEach(() => {
  enrolled.current = true
  replace.mockReset()
})

afterEach(() => {
  for (const tree of mounted.splice(0)) {
    act(() => tree.unmount())
  }
})

describe('a cloud-bot run link on the phone', () => {
  it('resolves as this phone and replaces itself with the run', async () => {
    const gateway = useGateway()
    await render(TOKEN)
    expect(gateway.calls.map((call) => call.path)).toEqual([LINK_PATH])
    expect(gateway.calls[0]?.authorization).toBe('Bearer device-token')
    expect(replace).toHaveBeenCalledWith(`/cloud-bots/runs/${RUN}`)
  })

  it('reads a denied, another team’s, an unknown and a malformed link the same, and opens nothing', async () => {
    const refusals = [
      { status: 403, body: { error: { code: 'capability_required', message: 'Needs inspect.' } } },
      { status: 404, body: { error: { code: 'not_found', message: 'Not found.' } } }
    ]
    const lines: string[] = []
    for (const refusal of refusals) {
      useGateway({ answers: { [`GET ${LINK_PATH}`]: refusal } })
      lines.push(line(await render(TOKEN)))
    }
    // Cloud bots off for the team: the gateway answers 404 for every route.
    useGateway({ denied: true })
    lines.push(line(await render(TOKEN)))
    const malformed = useGateway()
    lines.push(line(await render(runLinkTokenOf('not-a-token'))))
    expect(lines).toEqual([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN])
    expect(malformed.calls).toEqual([])
    expect(replace).not.toHaveBeenCalled()
  })

  it('asks for nothing before the phone is connected to Orca Cloud', async () => {
    enrolled.current = false
    const gateway = useGateway()
    const root = await render(TOKEN)
    expect(line(root)).toBe('Connect this phone to Orca Cloud to open this run.')
    expect(gateway.calls).toEqual([])
    expect(replace).not.toHaveBeenCalled()
  })

  it('takes only a single well-formed token from the route', () => {
    expect(runLinkTokenOf(TOKEN)).toBe(TOKEN)
    for (const bad of [
      undefined,
      '',
      'short',
      `${TOKEN}x`,
      'AbCdEfGhIjKlMnOpQrSt/+',
      [TOKEN, TOKEN]
    ]) {
      expect(runLinkTokenOf(bad)).toBeNull()
    }
  })
})
