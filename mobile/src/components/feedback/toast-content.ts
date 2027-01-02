// No React Native here, so code that runs under Node can import this.

/** One thing to do about the message, such as Restart, beside it in the toast. */
export type TransientToastAction = { label: string; onPress: () => void }

/** A toast's words and its one action, if any: the shape every toast takes, e.g. the shared update line. */
export type ToastContent = {
  message: string
  action?: TransientToastAction | null
  /** Its caller reads it out, so the toast does not. */
  spoken?: true
  /** Why the tap just made failed: it shows at once, and a toast with an action comes back after it. */
  failure?: true
}

/** A toast given as words alone or with its action. */
export function toastContent(toast: string | ToastContent): ToastContent {
  return typeof toast === 'string' ? { message: toast } : toast
}
