import { useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { CHAT_MOVE_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'

/** Whether this computer moves bots at all. */
export const useMovesBots = (): boolean =>
  useSyncExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    () =>
      !isPairedWebClientWindow() &&
      readLocalRuntimeCapabilitiesOrUnknown()?.includes(CHAT_MOVE_RUNTIME_CAPABILITY) === true
  )
