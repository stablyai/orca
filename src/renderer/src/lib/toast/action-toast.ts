import { toast, type ExternalToast } from 'sonner'

// Why: a button needs time to be reached by keyboard; 4 s (the toaster default) is too short.
export const ACTION_TOAST_DURATION_MS = 6000

export type ActionToastType = 'default' | 'message' | 'success' | 'info' | 'warning' | 'error'

/** The owner retires the offer itself (onAutoClose) when this runs out. Never on an error. */
type OfferExpiry = { offerExpiresAfterMs: number }

export type ActionToastTiming =
  /** The button recovers what the user would otherwise lose (Copy prompt, Reopen composer), so it stays. */
  | 'recovers-user-data'
  /** Not an error toast, but the user reads it as one (a failure, a guard on a risky step), so it stays. */
  | 'reads-as-error'
  /** The owner holds it open (a destructive choice) and closes it itself. */
  | 'stays'
  | OfferExpiry

export type ActionToastOptions = Omit<ExternalToast, 'duration'> & {
  /** Only `undefined`, so a same-id reissue can still clear an earlier toast's duration. */
  duration?: undefined
  timing?: ActionToastTiming
  /** Buttons rendered in the message or description, which the toast's action fields can't show. */
  interactiveBody?: boolean
  /** Lifetime when a conditional button is absent; a toast without a button keeps its own timing. */
  durationWithoutButton?: number
}

export type ErrorActionToastOptions = Omit<ActionToastOptions, 'timing'> & {
  timing?: Exclude<ActionToastTiming, OfferExpiry>
}

/** Errors (and what reads as one) and data-recovery offers stay; other toasts with a button close after 6 s. */
export function actionToastDuration(
  type: ActionToastType,
  options: Pick<
    ActionToastOptions,
    'action' | 'cancel' | 'timing' | 'interactiveBody' | 'durationWithoutButton'
  >
): number | undefined {
  const { timing } = options
  if (timing === 'stays') {
    return Infinity
  }
  // An error always stays, even if a caller slipped an expiry past the type.
  if (typeof timing === 'object' && type !== 'error') {
    return timing.offerExpiresAfterMs
  }
  if (!options.action && !options.cancel && !options.interactiveBody) {
    return options.durationWithoutButton
  }
  return type === 'error' || timing === 'recovers-user-data' || timing === 'reads-as-error'
    ? Infinity
    : ACTION_TOAST_DURATION_MS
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
    error: (message: ToastMessage, options?: ErrorActionToastOptions) =>
      showActionToast('error', message, options),
    dismiss: toast.dismiss
  }
)
