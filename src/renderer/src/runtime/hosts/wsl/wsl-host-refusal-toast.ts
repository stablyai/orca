import { toast } from 'sonner'
import type { WslHostServerStop } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'

const refusalToastId = (environmentId: string): string => `wsl-host-refusal:${environmentId}`

/** A refused Restart or Remove names what to do first, so it stays; one per host, the newest wins. */
export function wslHostRefusalToast(environmentId: string): { id: string; duration: number } {
  return { id: refusalToastId(environmentId), duration: Infinity }
}

/** Only once a try worked: a refusal within 200 ms of a dismissal would vanish with the old one. */
export function dismissWslHostRefusal(environmentId: string): void {
  toast.dismiss(refusalToastId(environmentId))
}

/** A Remove that kept the host says so in a new refusal, which replaces the old one. */
export function dismissWslHostRefusalUnlessKept(
  environmentId: string,
  serverStop: WslHostServerStop | undefined
): void {
  if (serverStop?.stopped !== false || !serverStop.kept) {
    dismissWslHostRefusal(environmentId)
  }
}
