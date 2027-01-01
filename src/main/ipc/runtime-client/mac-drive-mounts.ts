import { systemPreferences } from 'electron'

/** macOS reports mounts through its disk service, so this works while the file event service hangs. */
export function onMacDriveMounted(listener: () => void): () => void {
  if (process.platform !== 'darwin') {
    return () => {}
  }
  const id = systemPreferences.subscribeWorkspaceNotification(
    'NSWorkspaceDidMountNotification',
    listener
  )
  return () => systemPreferences.unsubscribeWorkspaceNotification(id)
}
