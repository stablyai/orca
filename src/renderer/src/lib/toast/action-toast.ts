import { toast, type ExternalToast } from 'sonner'

// Why: a button needs time to be reached by keyboard; 4 s (the toaster default) is too short.
export const ACTION_TOAST_DURATION_MS = 6000

export type ActionToastType = 'default' | 'message' | 'success' | 'info' | 'warning' | 'error'

export type ActionToastTiming =
  /** The button recovers what the user would otherwise lose (Copy prompt, Reopen composer), so it stays. */
  | 'recovers-user-data'
  /** The owner holds it open (a destructive choice, a retry in flight) and closes it itself. */
  | 'stays'
  /** The owner retires the offer itself (onAutoClose) when this runs out. */
  | { offerExpiresAfterMs: number }

export type ActionToastOptions = Omit<ExternalToast, 'duration'> & {
  /** Only `undefined`, so a same-id reissue can still clear an earlier toast's duration. */
  duration?: undefined
  timing?: ActionToastTiming
  /** Buttons rendered in the message or description, which the toast's action fields can't show. */
  interactiveBody?: boolean
  /** Lifetime when a conditional button is absent; a toast without a button keeps its own timing. */
  durationWithoutButton?: number
}

/** Errors and data-recovery offers stay until dismissed; other toasts with a button close after 6 s. */
export function actionToastDuration(
  type: ActionToastType,
  options: Pick<
    ActionToastOptions,
    'action' | 'cancel' | 'timing' | 'interactiveBody' | 'durationWithoutButton'
  >
): number | undefined {
  const { timing } = options
  if (typeof timing === 'object') {
    return timing.offerExpiresAfterMs
  }
  if (timing === 'stays') {
    return Infinity
  }
  if (!options.action && !options.cancel && !options.interactiveBody) {
    return options.durationWithoutButton
  }
  return type === 'error' || timing === 'recovers-user-data' ? Infinity : ACTION_TOAST_DURATION_MS
}

type ToastMessage = Parameters<typeof toast.success>[0]

function showActionToast(
  type: ActionToastType,
  message: ToastMessage,
  options: ActionToastOptions = {}
): string | number {
  const {
    timing: _timing,
    interactiveBody: _body,
    durationWithoutButton: _plain,
    ...rest
  } = options
  const duration = actionToastDuration(type, options)
  // Absent rather than undefined, so a reissue keeps the duration Sonner merged from the earlier toast.
  const data: ExternalToast = duration === undefined ? rest : { ...rest, duration }
  return type === 'default' ? toast(message, data) : toast[type](message, data)
}

/** Sonner's toast for toasts with a button: the timing comes from the type and the button. */
export const actionToast = Object.assign(
  (message: ToastMessage, options?: ActionToastOptions) =>
    showActionToast('default', message, options),
  {
    message: (message: ToastMessage, options?: ActionToastOptions) =>
      showActionToast('message', message, options),
    success: (message: ToastMessage, options?: ActionToastOptions) =>
      showActionToast('success', message, options),
    info: (message: ToastMessage, options?: ActionToastOptions) =>
      showActionToast('info', message, options),
    warning: (message: ToastMessage, options?: ActionToastOptions) =>
      showActionToast('warning', message, options),
    error: (message: ToastMessage, options?: ActionToastOptions) =>
      showActionToast('error', message, options),
    dismiss: toast.dismiss
  }
)
