import { useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { translate } from '@/i18n/i18n'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { runtimeTargetSupportsCapability } from '@/runtime/rpc/compatibility/runtime-target-capability'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { GOOGLE_GMAIL_READONLY_CAPABILITY } from '#shared/google/google-connect-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

export function useReadOnlyGmailAvailable(target: RuntimeClientTarget): boolean {
  const remote = useRuntimeEnvironmentCapability(
    runtimeTargetEnvironmentId(target),
    GOOGLE_GMAIL_READONLY_CAPABILITY
  )
  const local = useSyncExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    () =>
      readLocalRuntimeCapabilitiesOrUnknown()?.includes(GOOGLE_GMAIL_READONLY_CAPABILITY) === true
  )
  return target.kind === 'environment' ? remote : !isPairedWebClientWindow() || local
}

/** A paired host can change after the picker opens. Older hosts silently filter unknown answers. */
export async function requireReadOnlyGmailHost(target: RuntimeClientTarget): Promise<void> {
  if (target.kind === 'local' && !isPairedWebClientWindow()) {
    return
  }
  if (!(await runtimeTargetSupportsCapability(target, GOOGLE_GMAIL_READONLY_CAPABILITY))) {
    throw new Error(
      translate(
        'bots.google.readOnlyUnavailable',
        'This server hasn’t confirmed support for read-only Gmail. Check the connection or update Orca.'
      )
    )
  }
}
