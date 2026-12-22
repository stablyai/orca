import { toast } from 'sonner'
import { brandDisplayText } from '../../../../shared/quibo/display-text'

const TOAST_KINDS = ['error', 'warning', 'info', 'message', 'success'] as const

const brand = <T>(value: T): T | string =>
  typeof value === 'string' ? brandDisplayText(value) : value

let installed = false

/** Toasts often show a host's or Orca's raw error text, from hundreds of call sites. */
export function installBrandedToasts(): void {
  if (installed) {
    return
  }
  installed = true
  for (const kind of TOAST_KINDS) {
    const show = toast[kind]
    toast[kind] = (message, data) =>
      show(
        brand(message),
        typeof data?.description === 'string'
          ? { ...data, description: brandDisplayText(data.description) }
          : data
      )
  }
}
