// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { GoogleHostView } from './google/google-connect-client'
import { useConnectorSetup } from './ConnectorSetupDialogs'

const google = vi.hoisted(() => ({ reads: [] as ((view: GoogleHostView) => void)[] }))
vi.mock('./google/google-connect-client', () => ({
  refreshGoogle: () => new Promise((resolve) => google.reads.push(resolve)),
  importGoogleApp: vi.fn()
}))
vi.mock('./google/setup-cards/google-setup-run-store', () => ({
  startGoogleSetupInChat: async () => {},
  answerGoogleSetup: async () => {}
}))

const bot: Bot = {
  id: 'bot-cos',
  name: 'CoS',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'cos',
  folderWorkspaceId: 'fw-cos',
  agent: 'claude',
  avatar: mascotAvatar('K2'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  google: false,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

// No Google app on the host: Connect Google asks Orca hosted or Self hosted.
const noApp: GoogleHostView = {
  status: 'ready',
  google: { client: null, accounts: [], defaultAccount: null, bots: [] }
}

function ConnectGoogle(): React.JSX.Element {
  const setup = useConnectorSetup(bot)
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

// #70562: a slow read from an earlier click reopened the dialog Continue had just closed.
it('keeps the host choice closed after Continue when an earlier Connect Google read lands late', async () => {
  render(<ConnectGoogle />)
  fireEvent.click(screen.getByRole('button', { name: 'Connect Google' }))
  fireEvent.click(screen.getByRole('button', { name: 'Connect Google' }))
  const [first, second] = google.reads
  await act(async () => second(noApp))
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
  expect(screen.queryByRole('dialog')).toBeNull()

  await act(async () => first(noApp))
  expect(screen.queryByRole('dialog')).toBeNull()
})

// Reads on one host answer in order, so the usual case: the earlier read lands, then the later one.
it('opens the host choice only for the latest Connect Google read when reads land in order', async () => {
  render(<ConnectGoogle />)
  fireEvent.click(screen.getByRole('button', { name: 'Connect Google' }))
  fireEvent.click(screen.getByRole('button', { name: 'Connect Google' }))
  const [first, second] = google.reads
  await act(async () => first(noApp))
  expect(screen.queryByRole('dialog')).toBeNull()

  await act(async () => second(noApp))
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})
