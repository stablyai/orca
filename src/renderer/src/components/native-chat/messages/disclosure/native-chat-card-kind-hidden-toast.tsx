import { toast } from 'sonner'
import { actionToast } from '@/lib/toast/action-toast'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

const NATIVE_CHAT_CARD_KIND_HIDDEN_TOAST_ID = 'native-chat-card-kind-hidden'

/** Turns a chat card kind off everywhere and says once where to turn it back on. */
export function hideNativeChatCardKind(
  updates: Partial<GlobalSettings>,
  settingsSectionId: string,
  title: string
): Promise<void> {
  const { updateSettingsOrThrow, openSettingsPage, openSettingsTarget } = useAppStore.getState()
  return updateSettingsOrThrow(updates).then(
    () =>
      void actionToast.success(title, {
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
              {translate(
                'components.native-chat.cardKindHidden.settingsLink',
                'Settings > Chat UI > Turn activity'
              )}
            </button>
          </p>
        ),
        interactiveBody: true,
        dismissible: true
      }),
    () =>
      void toast.error(
        translate(
          'components.native-chat.cardKindHidden.failed',
          "Couldn't save that. You can turn it off in Settings > Chat UI > Turn activity."
        )
      )
  )
}
