import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

const NATIVE_CHAT_CARD_KIND_HIDDEN_TOAST_ID = 'native-chat-card-kind-hidden'
// Long enough to reach the link; Settings stays reachable after it goes.
const NATIVE_CHAT_CARD_KIND_HIDDEN_TOAST_DURATION_MS = 10_000

/** Turns a chat card kind, or bare `#123` links, off everywhere and says once where to turn it back on. */
export function hideNativeChatCardKind(
  updates: Partial<GlobalSettings>,
  settingsSectionId: string,
  title: string,
  settingsGroup: 'turnActivity' | 'behavior' = 'turnActivity'
): Promise<void> {
  const { updateSettingsOrThrow, openSettingsPage, openSettingsTarget } = useAppStore.getState()
  return updateSettingsOrThrow(updates).then(
    () =>
      void toast.success(title, {
        id: NATIVE_CHAT_CARD_KIND_HIDDEN_TOAST_ID,
        description: (
          <p className="text-sm text-popover-foreground/80">
            {translate(
              'components.native-chat.cardKindHidden.description',
              'You can change this anytime in'
            )}{' '}
            <button
              type="button"
              onClick={() => {
                openSettingsPage()
                openSettingsTarget({ pane: 'chat', repoId: null, sectionId: settingsSectionId })
                toast.dismiss(NATIVE_CHAT_CARD_KIND_HIDDEN_TOAST_ID)
              }}
              className="cursor-pointer font-medium text-popover-foreground underline underline-offset-2 hover:text-primary"
            >
              {settingsGroup === 'behavior'
                ? translate(
                    'components.native-chat.cardKindHidden.behaviorSettingsLink',
                    'Settings > Chat & voice > Chat UI > Behavior'
                  )
                : translate(
                    'components.native-chat.cardKindHidden.settingsLink',
                    'Settings > Chat & voice > Chat UI > Turn activity'
                  )}
            </button>
          </p>
        ),
        duration: NATIVE_CHAT_CARD_KIND_HIDDEN_TOAST_DURATION_MS,
        dismissible: true
      }),
    () =>
      void toast.error(
        settingsGroup === 'behavior'
          ? translate(
              'components.native-chat.cardKindHidden.behaviorFailed',
              "Couldn't save that. You can turn it off in Settings > Chat & voice > Chat UI > Behavior."
            )
          : translate(
              'components.native-chat.cardKindHidden.failed',
              "Couldn't save that. You can turn it off in Settings > Chat & voice > Chat UI > Turn activity."
            )
      )
  )
}
