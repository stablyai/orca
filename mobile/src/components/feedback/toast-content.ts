// No React Native here: the recorder's adapters import this under Node.

/** One thing to do about the message, such as Restart, beside it in the toast. */
export type TransientToastAction = { label: string; onPress: () => void }

/** A toast's words and its one action, if any: the shape every toast takes, e.g. the shared update line. */
export type ToastContent = {
  message: string
  action?: TransientToastAction | null
  /** The part of the message that truncates first, such as a branch name; the rest never clips. */
  name?: string | null
  /** An X for a notice kept up until answered; null keeps the notice's one-line layout once answered. */
  dismiss?: TransientToastAction | null
}

/** A toast given as words alone or with its action. */
export function toastContent(toast: string | ToastContent): ToastContent {
  return typeof toast === 'string' ? { message: toast } : toast
}
