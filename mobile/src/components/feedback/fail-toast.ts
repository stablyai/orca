import { triggerError } from '../../platform/haptics/haptics'

/** A toast for something the person asked for that failed: it buzzes as it shows. */
export function failToast<Rest extends unknown[]>(
  show: (message: string, ...rest: Rest) => void,
  message: string,
  ...rest: Rest
): void {
  triggerError()
  show(message, ...rest)
}
