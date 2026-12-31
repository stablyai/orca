import { toast } from 'sonner'

const refusalToastId = (environmentId: string): string => `wsl-host-refusal:${environmentId}`

/** A refused Restart or Remove names what to do first, so it stays; one per host, the newest wins. */
export function wslHostRefusalToast(environmentId: string): { id: string; duration: number } {
  return { id: refusalToastId(environmentId), duration: Infinity }
}

/** The user tries again, or keeps the host: the last refusal no longer says what is true. */
export function dismissWslHostRefusal(environmentId: string): void {
  toast.dismiss(refusalToastId(environmentId))
}
