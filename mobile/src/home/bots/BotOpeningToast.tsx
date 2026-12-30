import { useEffect, useMemo } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'
import { TransientToast } from '../../components/feedback/TransientToast'
import type { TransientToastAction } from '../../components/feedback/toast-content'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useShownAfter } from '../../components/motion/use-shown-after'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** A pin failure keeps its Retry action while a bot opens in the background. */
export function BotOpeningToast({
  onCancel,
  message,
  action,
  bottomInset
}: {
  onCancel: (() => void) | null
  message?: string | null
  action?: TransientToastAction | null
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const delayed = useShownAfter(!!onCancel, MOTION_ROLES.contentSwap.spinnerDelayMs)
  const loading = delayed && !message ? t('common.loading', 'Loading…') : null
  const cancelLabel = t('common.cancel', 'Cancel')
  const cancel = useMemo(
    () => onCancel && { label: cancelLabel, onPress: onCancel },
    [cancelLabel, onCancel]
  )
  useEffect(() => {
    if (Platform.OS === 'ios' && loading && cancel) {
      AccessibilityInfo.announceForAccessibility(`${loading} ${cancel.label}`)
    }
  }, [cancel, loading])
  return (
    <TransientToast
      message={loading ?? message ?? null}
      action={loading ? cancel : action}
      bottomInset={bottomInset}
    />
  )
}
