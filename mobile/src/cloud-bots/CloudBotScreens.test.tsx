// The phone's cloud-bot screens against the fake Sandbox Control gateway: real React Query hooks,
// the real gateway client and C1 parsing, with React Native and navigation stubbed out.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APPROVAL,
  BOT,
  CONV,
  RUN
} from '../../../src/shared/cloud-bots/cloud-bots-wire-fixture-samples'
import {
  createFakeCloudBotsGateway,
  gatewayFixtures,
  requestIdOf
} from '../../../src/shared/cloud-bots-gateway/cloud-bots-gateway-fake.test-fixture'
import type { CloudEnrollment } from '../cloud/cloud-device-identity'

const gatewayRef = vi.hoisted(() => {
  const ref: { current: null | { fetch: typeof fetch } } = { current: null }
  return ref
})
const push = vi.hoisted(() => vi.fn())
const openLink = vi.hoisted(() => vi.fn())
const forgetAll = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (options: { ios?: unknown }) => options.ios },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({ Bot: 'Icon', ChevronRight: 'Icon' }))
vi.mock('expo-router', () => ({ useRouter: () => ({ push, back: vi.fn() }) }))
vi.mock('../theme/use-mobile-color-scheme', () => ({
  useMobileColorScheme: () => 'light',
  useMobileColors: () => ({
    statusAmber: 'amber',
    accentBlue: 'blue',
    textPrimary: 'ink',
    textMuted: 'grey'
  })
}))
vi.mock('../theme/themed-styles', () => ({
  themedStyleSheet: (build: unknown) => build,
  useThemedStyles: () => new Proxy({}, { get: () => ({}) })
}))
vi.mock('../home/home-list-styles', () => ({ homeListStylesSheet: {} }))
vi.mock('../home/cloud-home-row-styles', () => ({ cloudHomeRowStylesSheet: {} }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(options?.[name] ?? ''))
}))
vi.mock('../worktree/agent-lineage/agent-row-display', () => ({ formatTimeAgo: () => '1m ago' }))
vi.mock('../platform/external-links/external-link', () => ({ openExternalLink: openLink }))
vi.mock('../components/list/ListGroup', () => ({
  ListRow: (props: Record<string, unknown>) => createElement('ListRow', props)
}))
vi.mock('../components/composer-input/TextField', () => ({ TextField: 'TextField' }))
vi.mock('../components/sheets/ConfirmModal', () => ({ ConfirmModal: 'ConfirmModal' }))
vi.mock('../settings/settings-screen-frame', () => ({
  SettingsScreen: (props: { title: string; children: ReactNode; overlays?: ReactNode }) =>
    createElement('SettingsScreen', { title: props.title }, props.children, props.overlays),
  SettingsSection: (props: Record<string, unknown>) => createElement('SettingsSection', props),
  SettingsEmptyRow: 'SettingsEmptyRow',
  SettingsNote: 'SettingsNote'
}))
vi.mock('../cloud/use-cloud-workspaces', () => ({
  useCloudEnrollment: () => ({ deviceSessionId: 'ds_phone' }),
  useScreenFocused: () => true
}))
vi.mock('../cloud/cloud-session', () => ({
  loadCloudControlPlane: async () => ({
    baseUrl: 'https://api.orca.test',
    token: () => 'device-token',
    fetch: gatewayRef.current!.fetch
  }),
  useCloudHostRemoval: () => ({}),
  forgetAllCloudAccess: forgetAll
}))

import { CloudBotRunScreen } from './CloudBotRunScreen'
import { CloudBotRunsScreen } from './CloudBotRunsScreen'
import { CloudBotsHomeRow } from './CloudBotsHomeRow'
import { CloudBotsScreen } from './CloudBotsScreen'

const runFixture = gatewayFixtures.runDetail()
/** Every tree this test mounted, unmounted after it (no nullable renderer to track). */
const mounted: ReactTestRenderer[] = []

function unmountAll() {
  for (const tree of mounted.splice(0)) {
    act(() => tree.unmount())
  }
}

function useGateway(options: Parameters<typeof createFakeCloudBotsGateway>[0] = {}) {
  const gateway = createFakeCloudBotsGateway(options)
  gatewayRef.current = gateway
  return gateway
}

async function render(element: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    mounted.push(create(createElement(QueryClientProvider, { client }, element)))
  })
  const tree = mounted.at(-1)
  if (!tree) {
    throw new Error('nothing rendered')
  }
  // Lets the queries' fetches answer and re-render.
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  return tree.root
}

// Host elements carry their name as a string type; ElementType's union hides that from a plain ===.
const PHONE: CloudEnrollment = {
  controlPlaneUrl: 'https://api.orca.test',
  deviceSessionId: 'ds_phone',
  label: 'Phone',
  enrolledAt: 0
}
const isTextField = (node: ReactTestInstance) => String(node.type) === 'TextField'
const isListRow = (node: ReactTestInstance) =>
  typeof node.type === 'string' && String(node.type) === 'ListRow'
const rows = (root: ReactTestInstance) => root.findAll(isListRow)
const titles = (root: ReactTestInstance) => rows(root).map((row) => String(row.props.title))
const text = (root: ReactTestInstance) =>
  root
    .findAll((node) => typeof node.type === 'string')
    .flatMap((node) => node.children.filter((child): child is string => typeof child === 'string'))

beforeEach(() => {
  push.mockReset()
  openLink.mockReset()
})

afterEach(() => {
  unmountAll()
})

describe('cloud bots on the phone', () => {
  it('lists the bots this person may use, with what they can do', async () => {
    const gateway = useGateway()
    const root = await render(createElement(CloudBotsScreen))
    const bot = rows(root).find((row) => row.props.title === 'Payments bot')!
    expect(bot.props.subtitle).toBe('On · You can ask, see runs, stop runs')
    act(() => bot.props.onPress())
    expect(push).toHaveBeenCalledWith(`/cloud-bots/${BOT}`)
    expect(gateway.calls.every((call) => call.authorization === 'Bearer device-token')).toBe(true)
    expect(gateway.calls.map((call) => call.path)).toContain(
      '/v1/team/cloud-bots/runs?needsMe=1&limit=50'
    )
  })

  it('hides Home’s entry when cloud bots are off or there are none', async () => {
    useGateway({
      answers: {
        'GET /v1/team/cloud-bots': {
          status: 404,
          body: { error: { code: 'not_found', message: 'Not here.' } }
        }
      }
    })
    const off = await render(createElement(CloudBotsHomeRow, { enrollment: PHONE }))
    expect(off.findAll((node) => node.props.testID === 'cloud-bots-home-row')).toHaveLength(0)
    unmountAll()
    useGateway({ answers: { 'GET /v1/team/cloud-bots': { body: { bots: [] } } } })
    const none = await render(createElement(CloudBotsHomeRow, { enrollment: PHONE }))
    expect(none.findAll((node) => node.props.testID === 'cloud-bots-home-row')).toHaveLength(0)
    unmountAll()
    useGateway()
    const on = await render(createElement(CloudBotsHomeRow, { enrollment: PHONE }))
    expect(
      on.findAll((node) => node.props.testID === 'cloud-bots-home-row').length
    ).toBeGreaterThan(0)
  })

  it('shows a run’s state, the read-only board summary and the pull request', async () => {
    useGateway()
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(titles(root)).toEqual(
      expect.arrayContaining([
        'Needs you',
        '0 of 2 tasks done',
        'Workers',
        'Integrate',
        'Combine the work',
        'Merge blocked',
        'Open pull request',
        'Stop run'
      ])
    )
    const workers = rows(root).find((row) => row.props.title === 'Workers')!
    expect(workers.props.value).toBe('2 of 4 busy, 1 queued')
    act(() =>
      rows(root)
        .find((row) => row.props.title === 'Open pull request')!
        .props.onPress()
    )
    expect(openLink).toHaveBeenCalledWith('https://github.com/acme/payments/pull/12')
  })

  it('sends a follow-up to the run’s conversation and keeps its request id on a retry', async () => {
    const gateway = useGateway({
      answers: {
        [`POST /v1/team/cloud-bots/conversations/${CONV}/messages`]: {
          status: 503,
          body: { error: { code: 'unavailable', message: 'Down.' } }
        }
      }
    })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    const composer = root.find((node) => node.props.testID === 'cloud-bot-follow-up')
    act(() => composer.find(isTextField).props.onChangeText('Also update the docs'))
    const send = () => composer.findAll(isListRow)[0]!.props.onPress()
    await act(async () => {
      send()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => {
      send()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const posts = gateway.calls.filter((call) => call.method === 'POST')
    expect(posts).toHaveLength(2)
    expect(posts[0]!.body).toMatchObject({ v: 1, text: 'Also update the docs' })
    expect(requestIdOf(posts[0]!.body)).toBeDefined()
    expect(requestIdOf(posts[0]!.body)).toBe(requestIdOf(posts[1]!.body))
    expect(text(root)).toContain('Couldn’t reach Orca Cloud. Try again.')
  })

  it('hides stop, follow-up and the changes without the capabilities, and says to review in the app without a PR', async () => {
    useGateway({
      answers: {
        [`GET /v1/team/cloud-bots/runs/${RUN}`]: {
          body: { ...runFixture, publications: [], me: { capabilities: [] } }
        }
      }
    })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(titles(root)).not.toContain('Stop run')
    expect(root.findAll((node) => node.props.testID === 'cloud-bot-follow-up')).toHaveLength(0)
    expect(titles(root)).not.toContain('Open pull request')
    expect(text(root)).toContain('Review it in the Orca app.')
  })

  it('answers the bot’s question from Needs you', async () => {
    const needsYou = gatewayFixtures.needsYou()
    const review = needsYou.items[0]!
    const gateway = useGateway({
      answers: {
        'GET /v1/team/cloud-bots/needs-you': {
          body: {
            items: [
              {
                ...review,
                kind: 'question',
                actions: ['answer'],
                approval: {
                  ...review.approval,
                  kind: 'question',
                  state: 'pending',
                  prompt: 'Which DB?'
                }
              }
            ]
          }
        }
      }
    })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    const composer = root.find((node) => node.props.testID === 'cloud-bot-answer')
    act(() => composer.find(isTextField).props.onChangeText('Staging'))
    await act(async () => {
      composer.findAll(isListRow)[0]!.props.onPress()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const answer = gateway.calls.find((call) => call.method === 'POST')!
    expect(answer.path).toBe(`/v1/team/cloud-bots/approvals/${APPROVAL}/answer`)
    expect(answer.body).toMatchObject({ v: 1, answer: 'Staging' })
  })

  it('says a denied run does not exist, exactly as for a missing one', async () => {
    useGateway({ denied: true })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(text(root)).toContain('You don’t have access to this run, or it no longer exists.')
    expect(titles(root)).toEqual([])
  })

  it('says a run’s board is unavailable when it answers 404, and keeps the run', async () => {
    // A DM or private-channel run's board is its creator's alone (DESIGN 13.19); a lost grant reads the same.
    useGateway({
      answers: {
        [`GET /v1/team/cloud-bots/runs/${RUN}/board`]: {
          status: 404,
          body: { error: { code: 'not_found', message: 'Not found.' } }
        }
      }
    })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(titles(root)).toContain('Needs you')
    expect(titles(root)).not.toContain('Workers')
    expect(text(root)).toContain('You don’t have access to this run, or it no longer exists.')
  })

  it('shows a failed task’s fixed reason verbatim', async () => {
    const board = gatewayFixtures.runBoard()
    useGateway({
      answers: {
        [`GET /v1/team/cloud-bots/runs/${RUN}/board`]: {
          body: {
            ...board,
            tasks: [
              { ...board.tasks[0], state: 'failed', blockedReason: 'the checks failed' },
              ...board.tasks.slice(1)
            ]
          }
        }
      }
    })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(rows(root).some((row) => row.props.subtitle === 'the checks failed')).toBe(true)
  })

  it('reuses one request id when a failed stop is tried again', async () => {
    const gateway = useGateway({
      answers: {
        [`POST /v1/team/cloud-bots/runs/${RUN}/stop`]: {
          status: 503,
          body: { error: { code: 'unavailable', message: 'Down.' } }
        }
      }
    })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    const confirm = () =>
      root
        .find(
          (node) => String(node.type) === 'ConfirmModal' && node.props.title === 'Stop this run?'
        )
        .props.onConfirm()
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        confirm()
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
    const stops = gateway.calls.filter(
      (call) => call.path === `/v1/team/cloud-bots/runs/${RUN}/stop`
    )
    expect(stops).toHaveLength(2)
    expect(requestIdOf(stops[0]!.body)).toBeDefined()
    expect(requestIdOf(stops[0]!.body)).toBe(requestIdOf(stops[1]!.body))
  })

  it('shows the bot’s agent on its screen, Codex included (D5)', async () => {
    const getBot = gatewayFixtures.getBot()
    useGateway({
      answers: {
        [`GET /v1/team/cloud-bots/${BOT}`]: {
          body: {
            ...getBot,
            policy: { ...getBot.policy, harness: { agent: 'codex', model: 'gpt-5.5' } }
          }
        }
      }
    })
    const root = await render(createElement(CloudBotRunsScreen, { botId: BOT }))
    const agent = rows(root).find((row) => row.props.title === 'Agent')!
    expect(agent.props.value).toBe('Codex · gpt-5.5')
  })

  it('asks a bot from its screen and opens the new run', async () => {
    const gateway = useGateway()
    const root = await render(createElement(CloudBotRunsScreen, { botId: BOT }))
    const composer = root.find((node) => node.props.testID === 'cloud-bot-ask')
    act(() => composer.find(isTextField).props.onChangeText('Fix the flaky test'))
    await act(async () => {
      composer.findAll(isListRow)[0]!.props.onPress()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(gateway.calls.find((call) => call.method === 'POST')!.path).toBe(
      `/v1/team/cloud-bots/${BOT}/conversations`
    )
    expect(push).toHaveBeenCalledWith(`/cloud-bots/runs/${RUN}`)
  })

  it('drops cloud access when the phone’s session was revoked', async () => {
    useGateway({
      answers: {
        [`GET /v1/team/cloud-bots/runs/${RUN}`]: {
          status: 401,
          body: { error: { code: 'unauthenticated', message: 'Sign in.' } }
        }
      }
    })
    await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(forgetAll).toHaveBeenCalled()
  })
})

describe('reviewing a run’s changes on the phone', () => {
  const noNeeds = { 'GET /v1/team/cloud-bots/needs-you': { body: { items: [] } } }
  const unpublished = {
    [`GET /v1/team/cloud-bots/runs/${RUN}`]: { body: { ...runFixture, publications: [] } }
  }
  const press = async (row: { props: { onPress?: () => void } } | undefined) => {
    await act(async () => {
      row!.props.onPress!()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
  }
  const row = (root: ReactTestInstance, title: string) =>
    rows(root).find((entry) => entry.props.title === title)

  it('shows an unpublished task’s files and its patch on a tap, without a PR', async () => {
    const gateway = useGateway({ answers: { ...noNeeds, ...unpublished } })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(text(root)).not.toContain('Review it in the Orca app.')
    // Not read until asked: a diff can be large on a phone connection.
    expect(gateway.calls.some((call) => call.path.endsWith('/review-diff'))).toBe(false)
    await press(row(root, 'Review changes'))
    expect(gateway.calls.map((call) => call.path)).toContain(
      `/v1/team/cloud-bots/runs/${RUN}/tasks/fix-retry-test/review-diff`
    )
    expect(titles(root)).toEqual(expect.arrayContaining(['Files changed: 1', 'src/retry.test.ts']))
    await press(row(root, 'src/retry.test.ts'))
    expect(text(root)).toContain('@@ -1 +1 @@')
    // No approval waits on it, so there is nothing to decide here.
    expect(titles(root)).not.toContain('Approve and open PR')
  })

  it('requests changes on a pending approval, bound to the head and diff shown', async () => {
    const gateway = useGateway({ answers: unpublished })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(titles(root)).toContain('Approve and open PR')
    const composer = root.find((node) => node.props.testID === 'cloud-bot-request-changes')
    act(() => composer.find(isTextField).props.onChangeText('Keep the old timeout'))
    await press(composer.findAll(isListRow)[0])
    const decision = gateway.calls.find((call) => call.path.endsWith('/decision'))!
    expect(decision.path).toBe(`/v1/team/cloud-bots/approvals/${APPROVAL}/decision`)
    const diff = gatewayFixtures.reviewDiff()
    expect(decision.body).toMatchObject({
      v: 1,
      decision: 'request_changes',
      expectedHeadSha: diff.headSha,
      expectedDiffSha256: diff.diffSha256,
      note: 'Keep the old timeout'
    })
  })

  it('asks for a reload instead of approving when the head moved', async () => {
    const needsYou = gatewayFixtures.needsYou()
    const review = needsYou.items[0]!
    const moved = {
      ...review,
      approval: {
        ...review.approval!,
        binding: { ...review.approval!.binding!, headSha: 'f'.repeat(40) }
      }
    }
    const gateway = useGateway({
      answers: {
        ...unpublished,
        'GET /v1/team/cloud-bots/needs-you': { body: { items: [moved] } }
      }
    })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    expect(titles(root)).not.toContain('Approve and open PR')
    expect(root.findAll((node) => node.props.testID === 'cloud-bot-request-changes')).toHaveLength(
      0
    )
    const reads = gateway.calls.filter((call) => call.path.endsWith('/review-diff')).length
    await press(row(root, 'Load new changes'))
    expect(gateway.calls.filter((call) => call.path.endsWith('/review-diff')).length).toBe(
      reads + 1
    )
    expect(gateway.calls.some((call) => call.path.endsWith('/decision'))).toBe(false)
  })

  it('turns a stale refusal into a reload, never a second approval', async () => {
    useGateway({
      answers: {
        ...unpublished,
        [`POST /v1/team/cloud-bots/approvals/${APPROVAL}/decision`]: {
          status: 409,
          body: { error: { code: 'approval_stale', message: 'The diff changed.' } }
        }
      }
    })
    const root = await render(createElement(CloudBotRunScreen, { runId: RUN }))
    const confirm = root.find(
      (node) =>
        String(node.type) === 'ConfirmModal' && node.props.title === 'Approve and open the PR?'
    )
    await press(row(root, 'Approve and open PR'))
    await act(async () => {
      confirm.props.onConfirm()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
    expect(titles(root)).toContain('Load new changes')
    expect(titles(root)).not.toContain('Approve and open PR')
  })
})
