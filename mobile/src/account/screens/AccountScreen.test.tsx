import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AccountDeleteSheet } from './AccountDeleteSheet'

// What Account says once a deletion is over, with the sheet and the rows left out.

type SheetProps = Parameters<typeof AccountDeleteSheet>[0]
type Shown = { rows: Map<string, () => void>; sheet: SheetProps }

const shown = vi.hoisted((): Shown => ({
  rows: new Map(),
  sheet: { step: null, busy: false, onDelete: () => {}, onClose: () => {} }
}))
type StandIn = {
  email: string | null
  signIn: string | null
  left: boolean
  check: () => Promise<unknown>
  start: (onStarted: () => void) => Promise<unknown>
}
const account = vi.hoisted((): StandIn => ({
  email: 'alex@example.com',
  signIn: 'first',
  left: false,
  check: async () => ({ status: 'failed', error: 'reconnect_required' }),
  start: async () => ({ status: 'deleting' })
}))

vi.mock('react-native', () => ({
  ActivityIndicator: () => null,
  useWindowDimensions: () => ({ fontScale: 1 })
}))
vi.mock('expo-router', () => ({ useRouter: () => ({ back: () => {} }) }))
vi.mock('../../components/list/ListGroup', () => ({
  ListRow: ({ title, onPress }: { title: string; onPress: () => void }) => (
    shown.rows.set(title, onPress),
    null
  )
}))
vi.mock('../../components/sheets/ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('../../settings/settings-screen-frame', () => ({
  SettingsScreen: (props: { children: unknown; overlays: unknown }) => [
    props.children,
    props.overlays
  ],
  SettingsSection: ({ children }: { children: unknown }) => children
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('../../i18n/use-mobile-translation', async () => {
  const { translate } = await import('../../i18n/mobile-i18n')
  return { useMobileTranslation: () => translate }
})
vi.mock('./use-leave-for-home', () => ({
  useLeaveForHome: (leave: boolean) => void (account.left = leave)
}))
vi.mock('./AccountDeleteSheet', () => ({
  AccountDeleteSheet: (props: SheetProps) => ((shown.sheet = props), null)
}))
vi.mock('../phone-account', () => {
  const state = () => ({ account: account.email ? { email: account.email } : null })
  return {
    accountOn: (on: unknown) => on,
    usePhoneAccountState: state,
    phoneAccount: {
      getState: state,
      previewDeletion: () => account.check(),
      startDeletion: (_email: string, onStarted: () => void) => account.start(onStarted)
    }
  }
})
vi.mock('../computers/use-account-computers', () => ({ useSignInKey: () => account.signIn }))

const sheet = () => shown.sheet.step

async function openAccount(): Promise<() => Promise<void>> {
  const { AccountScreen } = await import('./AccountScreen')
  let drawn: ReactTestRenderer | undefined
  await act(async () => void (drawn = create(<AccountScreen />)))
  return () => act(async () => drawn?.update(<AccountScreen />))
}

beforeEach(() => {
  Object.assign(account, { email: 'alex@example.com', signIn: 'first', left: false })
})

const refused = { status: 'failed', error: 'reconnect_required', errorCode: 'reconnect_required' }
const preview = { email: 'alex@example.com', blocked: false, blockerReason: null, teams: [] }

it.each([
  ['a refused deletion', refused],
  ['a lost answer', { status: 'failed', error: 'no_answer' }]
])('closes for a person who was signed out before %s came', async (_name, result) => {
  account.start = async () => ((account.email = null), result)
  await openAccount()
  await act(async () => shown.sheet.onDelete('alex@example.com'))
  expect(account.left).toBe(true)
})

it('asks nothing of a person who was signed out during the check', async () => {
  account.check = async () => ((account.email = null), { status: 'ok', preview })
  await openAccount()
  await act(async () => shown.rows.get('Delete account')?.())
  expect(account.left).toBe(true)
})

it('drops the question once the same account is signed in again', async () => {
  account.start = async () => ((account.signIn = 'second'), refused)
  await openAccount()
  await act(async () => shown.sheet.onDelete('alex@example.com'))
  expect(account.left).toBe(false)
  expect(sheet()).toBeNull()
})

it('still says that a started deletion hit a problem, although that signs the phone out', async () => {
  account.start = async (onStarted) => {
    onStarted()
    account.email = account.signIn = null
    return { status: 'started_with_problem' }
  }
  await openAccount()
  await act(async () => shown.sheet.onDelete('alex@example.com'))
  expect(account.left).toBe(false)
  expect(sheet()?.notice?.title).toBe('Deletion started, but hit a problem')
})

it('never says nothing was changed when it could not check, as an earlier try may have deleted it', async () => {
  account.check = async () => refused
  await openAccount()
  await act(async () => shown.rows.get('Delete account')?.())
  expect(sheet()?.notice?.message).toBe('Try again, or email help@stably.ai.')

  account.check = async () => ({ status: 'failed', error: 'no_answer' })
  await act(async () => shown.rows.get('Delete account')?.())
  expect(sheet()?.notice?.title).toBe('Couldn’t confirm deletion')
})

it('closes at once for a person who is signed out while the deletion is out', async () => {
  account.start = () => new Promise(() => {})
  const redraw = await openAccount()
  await act(async () => shown.sheet.onDelete('alex@example.com'))
  Object.assign(account, { email: null, signIn: null })
  await redraw()
  expect(account.left).toBe(true)
})
