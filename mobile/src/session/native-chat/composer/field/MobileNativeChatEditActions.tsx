import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Button } from '../../../../ui/components/Button'

/** Cancel and Save for a queued message being edited, in Send's place. */
export function MobileNativeChatEditActions({
  canSave,
  saving,
  onCancel,
  onSave
}: {
  canSave: boolean
  /** The edit's save is on its way. */
  saving: boolean
  onCancel: () => void
  onSave: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <>
      <Button
        label={t('common.cancel', 'Cancel')}
        accessibilityLabel={t('chat.composer.cancelEditing', 'Cancel editing')}
        variant="secondary"
        className="shrink"
        onPress={onCancel}
      />
      <Button
        label={t('common.save', 'Save')}
        accessibilityLabel={t('chat.composer.saveEditedMessage', 'Save edited message')}
        className="shrink"
        loading={saving}
        disabled={!canSave}
        onPress={onSave}
      />
    </>
  )
}
