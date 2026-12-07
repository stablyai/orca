import { useState } from 'react'
import {
  consumePrelaunchedSimulatorSession,
  isManualSimulatorLaunchPending
} from '@/lib/simulator/launch/simulator-launch-coordination'
import {
  deviceLabel,
  simulatorPreviewStreamUrl,
  type EmulatorPaneSession,
  type EmulatorStreamInfo
} from './emulator-pane-types'

export type PrelaunchedEmulatorSessionState = {
  selectedUdid: string | null
  session: EmulatorPaneSession | null
  streamKey: string | null
  liveTarget: string | null
}

export function buildPrelaunchedEmulatorSessionState(
  info: EmulatorStreamInfo | null | undefined,
  configuredDefaultUdid: string | null
): PrelaunchedEmulatorSessionState {
  const liveTarget = info?.deviceUdid || info?.device || null
  return {
    selectedUdid: liveTarget || configuredDefaultUdid,
    session: info
      ? {
          attached: true,
          info: {
            ...info,
            displayName: deviceLabel(info),
            state: 'Booted'
          }
        }
      : null,
    streamKey: info && simulatorPreviewStreamUrl(info) ? String(Date.now()) : null,
    liveTarget
  }
}

/** The launcher's handoff at mount, plus whether its launch is still starting. Consumed once (useRef(expr)
 *  would consume and discard later prelaunches on rerender); an extra pane never takes the primary's. */
export function useInitialEmulatorPaneState(
  worktreeId: string,
  pane: string | undefined,
  configuredDefaultUdid: string | null
): PrelaunchedEmulatorSessionState & { loading: boolean } {
  const [prelaunched] = useState(() =>
    pane ? null : consumePrelaunchedSimulatorSession(worktreeId)
  )
  const state = buildPrelaunchedEmulatorSessionState(prelaunched, configuredDefaultUdid)
  const loading = !pane && !state.session && isManualSimulatorLaunchPending(worktreeId)
  return { ...state, loading }
}
