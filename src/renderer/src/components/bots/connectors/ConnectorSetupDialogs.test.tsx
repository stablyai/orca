// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeBot } from '../../automations/automations-page-fixtures'
import type { GoogleHostView } from '../google/google-connect-client'
// Loaded up front, so the lazy dialog never waits on a slow import.
import '../google/GoogleHostChoiceDialog'
import '../plugin-chat/BotPluginSetupDialog'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { refreshBotSlack } from '@/lib/bots/connectors/bot-slack-state'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import type { Bot } from '#shared/bot-types'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { BotWhoCanAskPicker } from '../access/BotWhoCanAskPicker'
import { BotLarkSetupDialog } from '../lark/BotLarkSetupDialog'
import { BotSlackCard } from '../slack/BotSlackCard'
import { useSlackWhoCanAsk } from '../slack/use-slack-who-can-ask'
import { pluginSetup } from '../plugin-chat/plugin-setup-request'
import { PluginSetupMount } from '../plugin-chat/PluginSetupMount'
import { useConnectorSetup } from './ConnectorSetupDialogs'

const google = vi.hoisted(() => {
  const reads: ((view: GoogleHostView) => void)[] = []
  return { reads }
})
vi.mock('../google/google-connect-client', () => ({
  refreshGoogle: () => new Promise((resolve) => google.reads.push(resolve)),
  importGoogleApp: vi.fn()
}))
vi.mock('../google/setup-cards/google-setup-run-store', () => ({
  startGoogleSetupInChat: async () => {},
  startImportedGoogleSetupInChat: async () => {}
}))

// No Google app on the host: Connect Google asks Orca hosted or Self hosted.
const noApp: GoogleHostView = {
  status: 'ready',
  google: { client: null, accounts: [], defaultAccount: null, bots: [] }
}

function ConnectGoogle(): React.JSX.Element {
  const setup = useConnectorSetup(makeBot())
  return (
    <>
      <button type="button" onClick={() => setup.start('google')}>
        Connect Google
      </button>
      {setup.dialogs}
    </>
  )
}

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(() => {
  cleanup()
  google.reads.length = 0
  vi.unstubAllGlobals()
})

// #70562: the first click's read opened the dialog, Continue closed it, and the second click's
// read opened it again. Only the latest click's read opens it now.
it('opens the host choice only for the latest Connect Google read', async () => {
  render(<ConnectGoogle />)
  const connect = (): boolean =>
    fireEvent.click(screen.getByRole('button', { name: 'Connect Google' }))
  // Opened once first, so the lazy dialog renders as soon as a read opens it.
  connect()
  await act(async () => google.reads[0](noApp))
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

  connect()
  connect()
  const [, first, second] = google.reads
  await act(async () => first(noApp))
  expect(screen.queryByRole('dialog')).toBeNull()

  await act(async () => second(noApp))
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

/** The Feishu/Lark setup; its computer leaves each QR code unanswered until `qr` is called. */
function openLarkSetup() {
  const sent: { method: string; params: unknown }[] = []
  const qr: ((reply: unknown) => void)[] = []
  const call = async ({ method, params }: { method: string; params?: unknown }) => {
    if (!method.startsWith('bots.lark.')) {
      throw new Error('test')
    }
    sent.push({ method: method.slice('bots.lark.'.length), params })
    const result =
      method === 'bots.lark.startQr'
        ? await new Promise((resolve) => qr.push(resolve))
        : { ok: false, error: 'network_error' }
    return { ok: true, result }
  }
  vi.stubGlobal('api', { ...window.api, runtime: { ...window.api?.runtime, call } })
  render(
    <TooltipProvider>
      <BotLarkSetupDialog bot={makeBot()} open onOpenChange={() => {}} />
    </TooltipProvider>,
    { wrapper: ConfirmationDialogProvider }
  )
  const click = (name: string | RegExp) =>
    act(async () => void fireEvent.click(screen.getByRole('button', { name })))
  return { sent, qr, click }
}

it('keeps the typed Feishu/Lark keys on the way back, and sends them only to the one picked last', async () => {
  const { sent, click } = openLarkSetup()
  const typed = () =>
    ['App ID', 'App Secret'].map((name) => screen.getByLabelText<HTMLInputElement>(name).value)
  await click(/^Feishu/)
  await click('Set up manually')
  const keys = ['cli_a1b2c3d4e5f60001', 'demo-secret-0001']
  fireEvent.change(screen.getByLabelText('App ID'), { target: { value: keys[0] } })
  fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: keys[1] } })
  await click('Back')
  await click(/^Lark/)
  await click('Set up manually')
  expect(typed()).toEqual(keys)
  await click('Connect')
  const logins = sent.filter(({ method }) => method === 'connectManual')
  expect(logins.map(({ params }) => params)).toEqual([
    expect.objectContaining({
      region: 'lark',
      appId: 'cli_a1b2c3d4e5f60001',
      appSecret: 'demo-secret-0001'
    })
  ])
})

it('ends a Feishu/Lark QR code that arrives after going back', async () => {
  const { sent, qr, click } = openLarkSetup()
  await click(/^Feishu/)
  await click('Back')
  const session = { sessionId: 'late', verificationUriComplete: 'https://open.feishu.cn/late' }
  await act(async () =>
    qr[0]({
      ok: true,
      value: { ...session, region: 'feishu', intervalSec: 5, expiresAt: 4_000_000_000_000 }
    })
  )
  expect(screen.getByRole('button', { name: /^Lark/ })).toBeTruthy()
  expect(sent).toContainEqual({ method: 'cancelQr', params: { sessionId: 'late' } })
})

// The setup was open when its bot went on a team: every refused read was asked again, without an end.
it('stops asking the host once only the owner may connect the app', async () => {
  const bot = { ...makeBot(), shareViewer: { accountId: 'bo', ownerName: 'Ada', teammates: [] } }
  const asked: string[] = []
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      call: async ({ method }: { method: string }) => {
        asked.push(method)
        return { ok: false, error: { code: 'forbidden', message: 'refused' } }
      }
    }
  })
  publishBots([bot])
  render(<PluginSetupMount />, { wrapper: TooltipProvider })
  const app = { pluginKey: 'samples.acme', app: 'acme', name: 'Acme Chat', fields: [] }
  const claim = { status: 'pending' as const, accountId: 'acme/7', code: 'pair 482913' }
  const reads = () => asked.filter((method) => method === 'bots.plugin.claimState').length
  let setup = 0
  vi.useFakeTimers()
  try {
    act(() => void (setup = pluginSetup.open(bot, { app, accountId: claim.accountId, claim })))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText(claim.code)).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(reads()).toBe(2)
    // By hand, without a role: nothing new for them.
    const byHand = { ...bot.shareViewer, ownerConnects: true as const }
    act(() => publishBots([{ ...bot, shareViewer: byHand }]))
    expect(screen.getByText(claim.code)).toBeTruthy()
    act(() => publishBots([{ ...bot, shareViewer: { ...byHand, role: 'admin' as const } }]))
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(reads()).toBe(2)
    expect(screen.queryByText(claim.code)).toBeNull()
    expect(screen.getByText('Only the owner of this bot can connect this app.')).toBeTruthy()
  } finally {
    act(() => pluginSetup.close(setup))
    vi.useRealTimers()
  }
})

const inSlack: Extract<ConnectorBotSlackState, { state: 'installed' }> = {
  state: 'installed',
  teamId: 'T1',
  teamName: 'Acme',
  appId: 'A1',
  botUserId: 'UB',
  installerUserId: 'U-ben',
  installerName: 'Ben Park'
}
const scout = { ...makeBot(), slack: { appId: 'A1', teamId: 'T1' } }
const LINK = { name: 'Link', description: 'Link your Slack account' }

function stubSlack(slack: ConnectorBotSlackState): void {
  const answer = async () => ({ ok: true, value: slack })
  vi.stubGlobal(
    'api',
    withBotConnectorRuntime({
      ...window.api,
      botSlack: { state: answer, members: async () => ({ ok: false, error: 'test' }) }
    })
  )
  publishBots([scout])
}

// The cloud says needsOwner only while it offers the link: without it a Link button would lead nowhere.
it('asks the owner to link Slack only while linking is offered', async () => {
  stubSlack(inSlack)
  render(<BotSlackCard bot={scout} teamId="T1" defaultOpen />, {
    wrapper: ConfirmationDialogProvider
  })
  await screen.findByRole('button', { name: 'Add people' })
  await act(async () => void (await refreshBotSlack(scout)))
  expect(screen.queryByRole('button', LINK)).toBeNull()
  expect(screen.getByText('You')).toBeTruthy()

  stubSlack({ ...inSlack, needsOwner: true })
  await act(async () => void (await refreshBotSlack(scout)))
  expect(screen.getByRole('button', LINK)).toBeTruthy()
})

// Ben installed Scout for Maya: he counted as its owner, and could not be added to who can ask.
it.each<[string, Partial<typeof inSlack>, string | null, string]>([
  ['the poster holds the token', { poster: { name: 'Ben Park' } }, null, 'You'],
  ['linked', { owner: { userId: 'U-maya', name: 'Maya Lin' } }, 'U-maya', 'Maya Lin']
])('never takes the installer for the owner: %s', async (_case, extra, ownerId, shown) => {
  stubSlack({ ...inSlack, ...extra })
  const { result } = renderHook(() => useSlackWhoCanAsk(scout, 'T1'))
  await waitFor(() => expect(result.current.workspace).toBe('Acme'))
  expect(result.current.ownerId).toBe(ownerId)

  render(<BotWhoCanAskInsetList bot={scout} service={result.current} />, {
    wrapper: ConfirmationDialogProvider
  })
  expect(screen.getByText(shown)).toBeTruthy()
  expect(screen.queryByText('Ben Park')).toBeNull()
})

const person = (id: string, name: string) => ({
  id,
  name,
  source: 'slack' as const,
  workspaceId: 'T1'
})
const [priya, leo, omar] = [person('U-p', 'Priya'), person('U-l', 'Leo'), person('U-o', 'Omar')]
const team: BotWhoCanAskService = {
  listed: (members) => [...members],
  stamp: { source: 'slack', workspaceId: 'T1' },
  max: 200,
  search: async () => ({
    ok: true,
    value: { complete: true, members: [priya, omar, { id: 'U-maya', name: 'Maya' }] }
  }),
  errorMessage: () => 'Unavailable',
  searchPlaceholder: 'Search',
  peopleHeading: 'People',
  noMatch: () => ({ title: 'No one', detail: '' }),
  ownerId: 'U-maya',
  ownerName: 'Maya',
  kind: 'slack',
  connector: 'Slack',
  workspace: 'Acme',
  outsiders: 'Ask',
  notYet: ''
}
// Without the initial that stands for a picture.
const nameOf = (row: HTMLElement) => row.textContent?.slice(1)
const boxes = () =>
  screen
    .queryAllByRole('option')
    .map((row) => `${row.getAttribute('aria-checked') === 'true' ? '+' : '-'}${nameOf(row)}`)
const press = (name: string) => {
  const row = screen.getAllByRole('option').find((option) => nameOf(option) === name)
  fireEvent.click(row ?? document.body)
}
const openTicks = async (service: Partial<BotWhoCanAskService> = {}, rows = 3) => {
  const onSave = vi.fn()
  const picker = (members: Bot['members']) => (
    <BotWhoCanAskPicker
      bot={{ ...scout, members }}
      service={{ ...team, ...service }}
      onSave={onSave}
    />
  )
  // Leo left Slack: no search finds him.
  const view = render(picker([leo, priya]))
  await waitFor(() => expect(boxes()).toHaveLength(rows))
  return { onSave, now: (members: Bot['members']) => view.rerender(picker(members)) }
}
it('adds and takes out in one save, and keeps what somebody else changed meanwhile', async () => {
  const { onSave, now } = await openTicks()
  expect(boxes()).toEqual(['+Leo', '+Priya', '-Omar'])
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  press('Omar')
  press('Leo')
  expect(boxes()).toEqual(['-Leo', '+Priya', '+Omar'])
  const ben = person('U-b', 'Ben')
  // Priya was taken out and Ben added elsewhere: neither is part of this save.
  now([leo, ben])
  expect(boxes()).toEqual(['-Leo', '-Priya', '+Ben', '+Omar'])
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    added: [expect.objectContaining({ id: 'U-o' })],
    removed: [leo]
  })
  // The computer takes out first, so a full list has room for whom it adds.
  const crowd = Array.from({ length: 198 }, (_, at) => person(`U-${at}`, `Person ${at}`))
  const newest = { ...scout, members: [...crowd, leo, ben] }
  const { members } = applyBotUpdates(newest, { removeMembers: [leo], addMembers: [omar] })
  expect(members).toEqual([...crowd, ben, omar])
})

it('forgets a tick taken back, or saved elsewhere, so a later save keeps what others changed', async () => {
  const { onSave, now } = await openTicks()
  press('Omar')
  press('Omar')
  now([leo, priya, omar])
  press('Leo')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(onSave).toHaveBeenLastCalledWith({ added: [], removed: [leo] })
  press('Leo')
  now([leo, priya])
  press('Omar')
  now([leo, priya, omar])
  // Ticked here and added elsewhere, then taken out there: this save must not add Omar again.
  now([leo, priya])
  press('Leo')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(onSave).toHaveBeenLastCalledWith({ added: [], removed: [leo] })
})

it('takes no more ticks at the limit until one is unticked', async () => {
  await openTicks({ max: 2 })
  press('Omar')
  expect(boxes()).toEqual(['+Leo', '+Priya', '-Omar'])
  expect(screen.getByText('2 people is the most here.')).toBeTruthy()
  press('Leo')
  press('Omar')
  expect(boxes()).toEqual(['-Leo', '+Priya', '+Omar'])
})

it('says a search that finds only the owner found somebody who can ask', async () => {
  const owner = async () => ({
    ok: true as const,
    value: { complete: true, members: [{ id: 'U-maya', name: 'Maya' }] }
  })
  await openTicks({ search: owner }, 2)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'maya' } })
  await screen.findByText('They can already ask')
  expect(boxes()).toEqual([])
  expect(screen.queryByText('No one')).toBeNull()
})
