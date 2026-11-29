import { sendToTrustedUIRenderer } from '../../ipc/ui'

/** Native copies run here never pass the renderer bridge; tell it so an older terminal retry goes stale. */
export function noticeNativeClipboardWrite(): void {
  sendToTrustedUIRenderer('clipboard:nativeWrite', null)
}
