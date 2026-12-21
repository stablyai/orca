import { MessageChannelMain } from 'electron'

export function clipboardWriteConfirmation(
  event: Electron.IpcMainInvokeEvent,
  id?: string
): (() => Promise<boolean>) | undefined {
  if (id === undefined) {
    return undefined
  }
  if (typeof id !== 'string' || id.length !== 36) {
    throw new Error('Invalid clipboard request id')
  }
  const frame = event.senderFrame
  return () => confirmClipboardWrite(frame, id)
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
