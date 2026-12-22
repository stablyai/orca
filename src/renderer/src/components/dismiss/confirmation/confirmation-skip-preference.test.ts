import { beforeEach, expect, it, vi } from 'vitest'
import { getGeneralConfirmationSearchEntries } from '@/components/settings/general/general-confirmations-search'
import { useAppStore } from '@/store'
import { persistConfirmationSkipPreference } from './confirmation-skip-preference'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const save = vi.fn(async (_updates: object) => {})

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ updateSettingsOrThrow: save })
})

it.each([
  ['skipDeleteChatConfirm', 'general', 'general-skip-delete-chat-confirm'],
  ['skipDeleteArtifactConfirm', 'general', 'general-skip-delete-artifact-confirm'],
  ['skipDeleteAutomationConfirm', 'general', 'general-skip-delete-automation-confirm'],
  ['skipRemovePhoneConfirm', 'general', 'general-skip-remove-phone-confirm'],
  ['skipBotAgentSwitchConfirm', 'bots', undefined],
  ['skipRemoveAccessConfirm', 'bots', undefined]
] as const)('%s: links to its switch once saved', async (setting, pane, sectionId) => {
  persistConfirmationSkipPreference(setting)
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
  expect(save).toHaveBeenCalledWith({ [setting]: true })
  expect(toast.error).not.toHaveBeenCalled()

  toast.success.mock.calls[0][1].action.onClick()
  const { activeView, settingsNavigationTarget } = useAppStore.getState()
  expect(activeView).toBe('settings')
  expect(settingsNavigationTarget).toMatchObject({ pane, repoId: null })
  expect(settingsNavigationTarget?.sectionId).toBe(sectionId)
  if (sectionId) {
    const rows = Object.values(getGeneralConfirmationSearchEntries())
    expect(rows.map((row) => ('id' in row ? row.id : null))).toContain(sectionId)
  }
})

it('says only that it failed when it was not saved', async () => {
  save.mockRejectedValueOnce(new Error('disk full'))
  persistConfirmationSkipPreference('skipDeleteAutomationConfirm')
  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Could not save the confirmation preference.')
  )
  expect(toast.success).not.toHaveBeenCalled()
})
