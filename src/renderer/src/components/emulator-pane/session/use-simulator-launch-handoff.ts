import { useEffect, useState } from 'react'
import {
  clearSimulatorDeviceChoice,
  consumePrelaunchedSimulatorSession,
  isSimulatorDeviceChoiceRequested
} from '@/lib/simulator/launch/simulator-launch-coordination'
import type { EmulatorSelectionRequired } from '../../../../../shared/emulator/emulator-opening-preferences'
import type { EmulatorPaneSession } from '@/lib/simulator/runtime/emulator-pane-types'

/** What the launch that opened this pane left for it, read once so later launches are kept. */
export function useSimulatorLaunchHandoff(worktreeId: string): {
  prelaunchedSession: EmulatorPaneSession['info'] | null
  requestedChoice: EmulatorSelectionRequired | null
} {
  const [handoff] = useState(() => ({
    prelaunchedSession: consumePrelaunchedSimulatorSession(worktreeId),
    requestedChoice: isSimulatorDeviceChoiceRequested(worktreeId) ? ('ask' as const) : null
  }))
  // Cleared once mounted: React can throw away a first render, and the next must still ask.
  useEffect(() => clearSimulatorDeviceChoice(worktreeId), [worktreeId])
  return handoff
}
