import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ConfirmState } from './bot-model-relay-view'

type Props = {
  confirm: ConfirmState
  model: string
  halted: boolean
  disabled: boolean
  onCancel: () => void
  onConfirm: () => void
}

/** Asks before a manual switch; shown inside the row of the model being switched to. */
export function BotModelRelayConfirm({
  confirm,
  model,
  halted,
  disabled,
  onCancel,
  onConfirm
}: Props): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="group"
      aria-label={t('bots.modelRelay.confirmSwitchTitle', 'Confirm model switch')}
      className="my-1 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs"
    >
      <div className="font-medium text-foreground">
        {halted
          ? t(
              'bots.modelRelay.confirmRetryTitle',
              'Continue the task with Model {{slot}} · {{model}}?',
              { slot: confirm.slot, model }
            )
          : t('bots.modelRelay.confirmSwitchTitleWith', 'Switch to Model {{slot}} · {{model}}?', {
              slot: confirm.slot,
              model
            })}
      </div>
      <div className="mt-0.5 text-muted-foreground">
        {confirm.done
          ? t('bots.modelRelay.confirmDoneBody', 'The next task will use this slot.')
          : t(
              'bots.modelRelay.confirmWorkingBody',
              'The current chat and progress are kept; the model order stays the same.'
            )}
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-model-relay-confirm="cancel"
          disabled={disabled}
          onClick={onCancel}
        >
          {t('bots.modelRelay.cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          variant="default"
          size="xs"
          data-model-relay-confirm="submit"
          disabled={disabled}
          onClick={onConfirm}
        >
          {halted
            ? t('bots.modelRelay.confirmRetry', 'Confirm retry')
            : t('bots.modelRelay.confirmSwitch', 'Confirm switch')}
        </Button>
      </div>
    </div>
  )
}
