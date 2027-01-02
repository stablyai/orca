import { useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { CHAT_MOVE_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { ORCA_CLOUD_BOT_MOVES_FLAG } from '#shared/orca-profiles/orca-cloud-capabilities'

/** Whether this computer can move bots. A move that began goes on when the account may start no more. */
export const useMovesBots = (): boolean =>
  useSyncExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    () =>
      !isPairedWebClientWindow() &&
      readLocalRuntimeCapabilitiesOrUnknown()?.includes(CHAT_MOVE_RUNTIME_CAPABILITY) === true
  )

/** Whether Orca Cloud lets this account start a move. An older one says nothing, which is no. */
export const useMayMoveBots = (): boolean =>
  useAppStoreKey(
    'orcaProfileAuthStatus',
    (auth) =>
      auth?.state === 'connected' && auth.capabilities?.flags?.[ORCA_CLOUD_BOT_MOVES_FLAG] === true
  )
