// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeBot } from '../../automations/automations-page-fixtures'
import type { GoogleHostView } from '../google/google-connect-client'
// Loaded up front, so the lazy dialog never waits on a slow import.
import '../google/GoogleHostChoiceDialog'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { BotSlackSection } from '../slack/BotSlackSection'
import { BotSlackSetupDialog } from '../slack/BotSlackSetupDialog'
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
  installerName: 'Ben Park',
  postAs: 'person',
  computerName: 'Studio Mac'
}
const scout = { ...makeBot(), slack: { appId: 'A1', teamId: 'T1' } }
const LINK = { name: 'Link', description: 'Link your Slack account' }
const REPLIES = { name: 'Your replies post as Studio Mac' }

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
it('asks the owner to link Slack only while linking is offered', () => {
  stubSlack(inSlack)
  const { rerender } = render(<BotSlackSection bot={scout} slack={inSlack} />, {
    wrapper: ConfirmationDialogProvider
  })
  expect(screen.queryByRole('button', LINK)).toBeNull()
  expect(screen.getByText('You')).toBeTruthy()

  rerender(<BotSlackSection bot={scout} slack={{ ...inSlack, needsOwner: true }} />)
  expect(screen.getByRole('button', LINK)).toBeTruthy()
})

it('shows who replies post as only until a bot is back from the computer name', () => {
  stubSlack(inSlack)
  const computer = { ...inSlack, postAs: 'computer' as const }
  const { rerender } = render(<BotSlackSection bot={scout} slack={computer} />, {
    wrapper: ConfirmationDialogProvider
  })
  expect(screen.getByRole('button', REPLIES)).toBeTruthy()

  rerender(<BotSlackSection bot={scout} slack={{ ...computer, postAsPending: 'person' }} />)
  expect(screen.getByRole('button', REPLIES)).toBeTruthy()
  expect(screen.getByRole('button', { name: /Approve in Slack/ })).toBeTruthy()

  rerender(<BotSlackSection bot={scout} slack={inSlack} />)
  expect(screen.queryByText('Your replies post as')).toBeNull()
})

// Its approval link still works in Slack, so the owner needs the way to cancel it.
it('shows a switch to the computer name that still waits, with Cancel', async () => {
  const waiting = { ...inSlack, poster: { name: 'Maya Chen' }, postAsPending: 'computer' as const }
  stubSlack(waiting)
  const setPostAs = vi.fn(async () => ({ ok: true, value: null }))
  Reflect.set(Reflect.get(window.api, 'botSlack'), 'setPostAs', setPostAs)
  render(<BotSlackSection bot={scout} slack={waiting} />, { wrapper: ConfirmationDialogProvider })
  expect(screen.getByRole('button', { name: 'Your replies post as Maya Chen' })).toBeTruthy()
  expect(
    screen.getByText('Switching to Studio Mac needs Ben Park to approve in Slack.')
  ).toBeTruthy()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
  expect(setPostAs).toHaveBeenCalledWith({ botId: scout.id, teamId: 'T1', cancel: true })
})

it('ends a new Slack setup without asking who replies post as', async () => {
  stubSlack({ ...inSlack, needsOwner: true })
  render(<BotSlackSetupDialog bot={scout} teamId="T1" open onOpenChange={() => {}} />, {
    wrapper: ConfirmationDialogProvider
  })
  expect(await screen.findByRole('button', LINK)).toBeTruthy()
  expect(screen.queryByText('Your replies post as')).toBeNull()
})
