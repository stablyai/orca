import { ipcRenderer } from 'electron'
import type { ProfileSessionOwner } from '../../shared/orca-profiles/profile-session-owner'
import { ProfileSessionWriteBarrier } from './profile-session-write-barrier'

// Captured before any hydration reads; profile-list IPC cannot relabel an old document's snapshots.
export const rendererProfileSessionOwner: ProfileSessionOwner =
  ipcRenderer.sendSync('session:owner')
const barrier = new ProfileSessionWriteBarrier()

export function invokeProfileSessionWrite<T>(channel: string, ...args: unknown[]): Promise<T> {
  return barrier.run(() => ipcRenderer.invoke(channel, ...args, rendererProfileSessionOwner))
}

export function holdProfileSessionWrites(requestId: string): Promise<void> {
  return barrier.hold(requestId)
}

export function resumeProfileSessionWrites(requestId: string): void {
  barrier.resume(requestId)
}
