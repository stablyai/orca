import { abortWhenRendererGone } from '../../ipc/renderer-requests/renderer-lifetime-abort'
import { publishClipboardText, reserveClipboardCopy } from './clipboard-text-publisher'
import { MessageChannelMain } from 'electron'
import { clipboardCopyOrder } from './clipboard-copy-order'

// One outstanding Explorer lookup per renderer. Only main issues publication order.
const tickets = new WeakMap<Electron.WebContents, number>()

export function beginClipboardCopy(sender: Electron.WebContents): number {
  const ticket = reserveClipboardCopy()
  tickets.set(sender, ticket)
  return ticket
}

export async function publishRendererClipboardText(
  event: Electron.IpcMainInvokeEvent,
  text: string,
  id?: string,
  ticket?: number
): Promise<void> {
  if (id === undefined) {
    return publishClipboardText(text, 'ordinary')
  }
  if (typeof id !== 'string' || id.length !== 36) {
    throw new Error('Invalid clipboard request id')
  }
  if (ticket === undefined) {
    return
  }
  if (tickets.get(event.sender) === ticket) {
    tickets.delete(event.sender)
  } else if (!clipboardCopyOrder.takeSelection(event.sender, ticket)) {
    return
  }
  const frame = event.senderFrame
  const lifetime = abortWhenRendererGone(event.sender)
  try {
    await publishClipboardText(text, 'ordinary', () => confirmClipboardWrite(frame, id), {
      senderId: event.sender.id,
      ticket,
      signal: lifetime.signal
    })
  } finally {
    lifetime.dispose()
  }
}

// The renderer owns workspace state. A private reply port ties its answer to this write.
function confirmClipboardWrite(frame: Electron.WebFrameMain | null, id: string): Promise<boolean> {
  if (!frame || frame.detached) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve, reject) => {
    const { port1, port2 } = new MessageChannelMain()
    // A hung renderer must not block unrelated clipboard operations indefinitely.
    const timeout = setTimeout(() => {
      port1.close()
      reject(new Error('Clipboard confirmation timed out'))
    }, 1500)
    port1.once('message', ({ data }) => {
      clearTimeout(timeout)
      resolve(data === true)
      port1.close()
    })
    port1.once('close', () => {
      clearTimeout(timeout)
      resolve(false)
    })
    port1.start()
    try {
      frame.postMessage('clipboard:confirmWrite', id, [port2])
    } catch (error) {
      clearTimeout(timeout)
      port1.close()
      reject(error)
    }
  })
}
