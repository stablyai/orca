// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeBot } from '../../automations/automations-page-fixtures'
import type { GoogleHostView } from '../google/google-connect-client'
// Loaded up front, so the lazy dialog never waits on a slow import.
import '../google/GoogleHostChoiceDialog'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { refreshBotSlack } from '@/lib/bot-slack-state'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { BotSlackCard } from '../slack/BotSlackCard'
import { useSlackWhoCanAsk } from '../slack/use-slack-who-can-ask'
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
const MAYAS = {
  accountId: 'acc-ben',
  role: 'member' as const,
  ownerName: 'maya',
  teammates: []
}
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

// Ben installed Scout for Maya: he was shown as its owner, and could not be added to who can ask.
it.each<[string, Partial<typeof inSlack>, string | null, string]>([
  ['an older cloud, naming a token’s holder', { poster: { name: 'Ben Park' } }, null, 'maya'],
  ['linked', { poster: { userId: 'U-maya', name: 'Maya Lin' } }, 'U-maya', 'Maya Lin'],
  ['not linked', {}, null, 'maya'],
  ['asked to link', { needsOwner: true }, null, 'maya']
])('never takes the installer for the owner: %s', async (_case, extra, ownerId, shown) => {
  const slack = { ...inSlack, ...extra }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stored bot is typed local; the catalog stamps its real host
  const shared = { ...scout, hostId: 'runtime:env-maya' as never, shareViewer: MAYAS }
  stubSlack(slack)
  const { result } = renderHook(() => useSlackWhoCanAsk(scout, 'T1'))
  await waitFor(() => expect(result.current.workspace).toBe('Acme'))
  expect(result.current.ownerId).toBe(ownerId)

  render(<BotWhoCanAskInsetList bot={shared} service={result.current} />, {
    wrapper: ConfirmationDialogProvider
  })
  expect(screen.getByText(shown)).toBeTruthy()
  expect(screen.queryByText('Ben Park')).toBeNull()
})
