// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeBot } from '../../automations/automations-page-fixtures'
import type { GoogleHostView } from '../google/google-connect-client'
// Loaded up front, so the lazy dialog never waits on a slow import.
import '../google/GoogleHostChoiceDialog'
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
