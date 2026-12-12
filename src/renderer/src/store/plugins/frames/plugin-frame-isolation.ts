import { create } from 'zustand'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store/index'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

/**
 * Whether this window can give plugin frames an isolated guest. Browser clients never can; the
 * desktop app learns it from the first frame entry main hands back (a guest, or the srcdoc
 * fallback when isolated frames are switched off). Null until then: assume it can.
 */
type PluginFrameIsolationState = {
  isolated: boolean | null
  /** The isolated-frames setting the answer was learned under; a change makes it unknown again. */
  learnedUnder?: boolean
}

export const usePluginFrameIsolationStore = create<PluginFrameIsolationState>()(() => ({
  isolated: null
}))

function isolatedFramesSetting(settings: GlobalSettings | null): boolean | undefined {
  return settings?.experimentalPluginIsolatedFrames
}

export function notePluginFrameIsolation(isolated: boolean): void {
  const learnedUnder = isolatedFramesSetting(useAppStore.getState().settings)
  const current = usePluginFrameIsolationStore.getState()
  if (current.isolated !== isolated || current.learnedUnder !== learnedUnder) {
    usePluginFrameIsolationStore.setState({ isolated, learnedUnder })
  }
}

let inFlightIsolationProbe: { setting: boolean | undefined; promise: Promise<boolean> } | null =
  null

/**
 * Resolves the effective plugin frame isolation policy before routing a file that needs an
 * isolated custom editor. Asks main once per setting value when the window has not learned it yet.
 */
export async function resolvePluginFramesIsolated(): Promise<boolean> {
  if (isWebClientLocation()) {
    return false
  }
  const setting = isolatedFramesSetting(useAppStore.getState().settings)
  const state = usePluginFrameIsolationStore.getState()
  const known = state.learnedUnder === setting ? state.isolated : null
  if (known !== null) {
    return known
  }
  const probe = typeof window !== 'undefined' ? window.api?.plugins?.isFrameIsolationEnabled : null
  if (!probe) {
    return setting !== false
  }
  if (!inFlightIsolationProbe || inFlightIsolationProbe.setting !== setting) {
    const request = probe()
      .then((isolated) => {
        if (isolatedFramesSetting(useAppStore.getState().settings) === setting) {
          notePluginFrameIsolation(isolated)
        }
        return isolated
      })
      .catch(() => setting !== false)
      .finally(() => {
        if (inFlightIsolationProbe?.promise === request) {
          inFlightIsolationProbe = null
        }
      })
    inFlightIsolationProbe = { setting, promise: request }
  }
  const isolated = await inFlightIsolationProbe.promise
  if (isolatedFramesSetting(useAppStore.getState().settings) !== setting) {
    return resolvePluginFramesIsolated()
  }
  return isolated
}

export function usePluginFramesIsolated(): boolean {
  const setting = useAppStore((state) => isolatedFramesSetting(state.settings))
  // Why: main's env override can still force a value, so a changed setting re-asks, not decides.
  const known = usePluginFrameIsolationStore((state) =>
    state.learnedUnder === setting ? state.isolated : null
  )
  return !isWebClientLocation() && known !== false
}
