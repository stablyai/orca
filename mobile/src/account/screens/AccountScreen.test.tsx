import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AccountDeletionStartResult } from '../../../../src/shared/orca-profiles/account-deletion'
import type { AccountDeleteSheet } from './AccountDeleteSheet'

// What Account says once a deletion is over, with the sheet and the rows left out.

type SheetProps = Parameters<typeof AccountDeleteSheet>[0]
type Shown = { rows: Map<string, () => void>; sheet: SheetProps }

const shown = vi.hoisted((): Shown => ({
  rows: new Map(),
  sheet: { step: null, busy: false, onDelete: () => {}, onClose: () => {} }
}))
const account = vi.hoisted(() => ({
  signedIn: true,
  check: async (): Promise<unknown> => ({ status: 'failed', error: 'reconnect_required' }),
  start: async (): Promise<unknown> => ({ status: 'deleting' })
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
vi.mock('./use-leave-for-home', () => ({ useLeaveForHome: () => {} }))
vi.mock('./AccountDeleteSheet', () => ({
  AccountDeleteSheet: (props: SheetProps) => ((shown.sheet = props), null)
}))
vi.mock('../phone-account', () => {
  const state = () => ({ account: account.signedIn ? { email: 'alex@example.com' } : null })
  return {
    accountOn: (on: unknown) => on,
    usePhoneAccountState: state,
    phoneAccount: {
      getState: state,
      previewDeletion: () => account.check(),
      startDeletion: () => account.start()
    }
  }
})

const sheet = () => shown.sheet.step

async function openAccount(): Promise<void> {
  const { AccountScreen } = await import('./AccountScreen')
  await act(async () => void create(<AccountScreen />))
}

beforeEach(() => {
  account.signedIn = true
})

it('closes the question instead of offering another try when the sign-in ended meanwhile', async () => {
  account.start = async (): Promise<AccountDeletionStartResult> => {
    account.signedIn = false
    return { status: 'failed', error: 'reconnect_required', errorCode: 'reconnect_required' }
  }
  await openAccount()
  await act(async () => shown.sheet.onDelete('alex@example.com'))
  expect(sheet()).toBeNull()
})

it('says nothing was changed only when the check can tell', async () => {
  await openAccount()
  await act(async () => shown.rows.get('Delete account')?.())
  expect(sheet()?.notice?.title).toBe('Couldn’t delete your account')

  account.check = async () => ({ status: 'failed', error: 'no_answer' })
  await act(async () => shown.rows.get('Delete account')?.())
  expect(sheet()?.notice?.title).toBe('Couldn’t confirm deletion')
})
