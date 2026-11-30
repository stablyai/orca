import { useCallback } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { subscribeMirroredKey } from '../../storage/mirrored-storage-keys'
import { useShellSideRelease } from '../use-shell-side-release'
import { TERMINAL_SETTINGS_STORAGE_KEYS } from './page-storage-keys'

export function useShellPageStorageAndSideRelease(
  refresh: () => Promise<unknown>,
  publish: () => void,
  overlay: boolean,
  routeGrants: readonly string[]
): void {
  useShellPageStorageRefresh(refresh, publish)
  useShellSideRelease(overlay, routeGrants, publish)
}

export function useShellPageStorageRefresh(refresh: () => Promise<unknown>, publish: () => void) {
  useFocusEffect(
    useCallback(() => {
      let focused = true
      const refreshAndPublish = () => {
        void refresh().then(
          () => {
            if (focused) {
              publish()
            }
          },
          (error: unknown) => console.warn('[web-shell] could not refresh page settings', error)
        )
      }
      const stopWatching = TERMINAL_SETTINGS_STORAGE_KEYS.map((key) =>
        subscribeMirroredKey(key, (_value, source) => {
          // A page write is source `page`. Echo the composer choices the way a pinch echoes text scale,
          // or the shell keeps the previous value and the open chat never hears it.
          const echoesPageWrite = (
            [
              'orca:terminalTextScale',
              'orca:composerUsageWindow',
              'orca:composerUsageDisplay',
              'orca:composerUsagePosition',
              'orca:usagePaceColorThresholds'
            ] as readonly string[]
          ).includes(key)
          if (focused && (source === 'persisted' || echoesPageWrite)) {
            publish()
          }
        })
      )
      refreshAndPublish()
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          refreshAndPublish()
        }
      })
      return () => {
        focused = false
        for (const stop of stopWatching) {
          stop()
        }
        sub.remove()
      }
    }, [refresh, publish])
  )
}
