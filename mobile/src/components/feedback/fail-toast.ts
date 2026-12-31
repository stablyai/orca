import { triggerError } from '../../platform/haptics/haptics'

/** A toast for something the person asked for that failed: it buzzes too, unless the toast's screen has gone (`show` gives false). */
export function failToast<Rest extends unknown[]>(
  show: (message: string, ...rest: Rest) => void,
  message: string,
  ...rest: Rest
): void {
  const shown: unknown = show(message, ...rest)
  if (shown !== false) {
    triggerError()
  }
}
