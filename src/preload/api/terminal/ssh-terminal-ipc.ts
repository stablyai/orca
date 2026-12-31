import { ipcRenderer } from 'electron'
import { documentIpcEnabled, ensureDocumentPort, sendStream } from '../../usage/backend-port-client'
import type { SSH_TERMINAL_INPUT } from '#shared/backend/backend-ssh-ipc-channels'

/** The first prompt or replay can precede the reply over main. */
export async function openSshStream<T>(channel: string, args: unknown): Promise<T> {
  if (documentIpcEnabled) {
    await ensureDocumentPort()
  }
  return ipcRenderer.invoke(channel, args)
}

export function sendSshInput(channel: (typeof SSH_TERMINAL_INPUT)[number], args: unknown): void {
  if (documentIpcEnabled) {
    // Never wait for a replacement port to deliver keys.
    sendStream({ t: 'ssh', c: channel, p: args })
  } else {
    ipcRenderer.send(channel, args)
  }
}
