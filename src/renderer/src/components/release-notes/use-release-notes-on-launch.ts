import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { decideReleaseNotesOnLaunch } from '../../../../shared/release-notes/release-notes-versions'
import { useReleaseNotesDialogStore } from './release-notes-dialog-store'

function recordSeen(version: string): void {
  void useAppStore
    .getState()
    .updateSettings({ releaseNotesLastSeenVersion: version })
    .catch(console.error)
}

/** Opens "Topo se actualizó" once after an update; a fresh install only records the version. */
export function useReleaseNotesOnLaunch(persistedUIReady: boolean): void {
  const settingsLoaded = useAppStoreKey('settings', (settings) => settings !== null)
  const ran = useRef(false)

  useEffect(() => {
    if (!persistedUIReady || !settingsLoaded || ran.current || isWebClientLocation()) {
      return
    }
    // Once per launch; StrictMode's remount must not cancel the run the ref already claimed.
    ran.current = true
    void (async () => {
      const currentVersion = await window.api.updater.getVersion()
      const settings = useAppStore.getState().settings
      const decision = decideReleaseNotesOnLaunch({
        currentVersion,
        lastSeenVersion: settings?.releaseNotesLastSeenVersion,
        showOnUpdate: settings?.releaseNotesShowOnUpdate
      })
      if (decision.action === 'none') {
        return
      }
      if (decision.action === 'record') {
        recordSeen(currentVersion)
        return
      }
      const notes = await window.api.updater.getReleaseNotes({
        fromVersion: decision.fromVersion,
        toVersion: currentVersion
      })
      // Offline or no notes yet: stay silent and try again next launch.
      if (notes.length === 0) {
        return
      }
      useReleaseNotesDialogStore.getState().open(notes)
      // Spent once shown, so quitting with it open does not bring it back.
      recordSeen(currentVersion)
    })().catch(console.error)
  }, [persistedUIReady, settingsLoaded])
}

/** Settings entry point: the running version's notes, or the newest release before it. */
export async function openCurrentReleaseNotes(): Promise<boolean> {
  const currentVersion = await window.api.updater.getVersion()
  const notes = await window.api.updater.getReleaseNotes({
    fromVersion: null,
    toVersion: currentVersion
  })
  if (notes.length === 0) {
    return false
  }
  useReleaseNotesDialogStore.getState().open(notes)
  return true
}
