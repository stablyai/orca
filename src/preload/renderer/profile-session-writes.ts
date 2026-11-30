import { ipcRenderer } from 'electron'
import type { ProfileSessionOwner } from '../../shared/orca-profiles/profile-session-owner'

// Captured before any hydration reads; profile-list IPC cannot relabel an old document's snapshots.
export const rendererProfileSessionOwner: ProfileSessionOwner =
  ipcRenderer.sendSync('session:owner')
const writes = new Set<Promise<unknown>>()
let held = false

export function invokeProfileSessionWrite<T>(channel: string, ...args: unknown[]): Promise<T> {
  if (held) {
    return Promise.reject(new Error('profile_session_writes_held'))
  }
  const write: Promise<T> = ipcRenderer.invoke(channel, ...args, rendererProfileSessionOwner)
  writes.add(write)
  void write.finally(() => writes.delete(write)).catch(() => {})
  return write
}

export async function holdProfileSessionWrites(): Promise<void> {
  held = true
  await Promise.all(writes)
}

export function resumeProfileSessionWrites(): void {
  held = false
}
