import type { MobileSessionGroups } from './mobile-session-groups'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

export type MobileBotHomeClearConfirmController = Pick<MobileSessionGroups, 'bot'>

/** Lightweight confirmation before clearing a Bot Home Chat so accidental taps cannot wipe context. */
export function MobileBotHomeClearConfirm({
  controller
}: {
  controller: MobileBotHomeClearConfirmController
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { homeClear } = controller.bot
  return (
    <ConfirmModal
      visible={homeClear.confirmVisible}
      title={t('session.botHomeClear.confirmTitle', 'Clear conversation?')}
      message={t(
        'session.botHomeClear.confirmMessage',
        'Clears this Home Chat context and starts fresh, the same as /clear.'
      )}
      confirmLabel={t('session.botHomeClear.confirmAction', 'Clear')}
      destructive
      onConfirm={homeClear.confirmClear}
      onCancel={homeClear.cancelClear}
    />
  )
}
