import {
  isWindowsTerminalCapabilityHost,
  useWindowsTerminalCapabilities
} from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Whether this computer, and the default host Settings describes, run Windows terminals. */
export function useSettingsNavigationWindowsHost({
  isWindows,
  isWebClient,
  runtimeTarget,
  runtimeTargetAvailable = true,
  windowsTerminalCapabilityOwnerKey
}: {
  isWindows: boolean
  isWebClient: boolean
  runtimeTarget: RuntimeClientTarget
  runtimeTargetAvailable?: boolean
  /** From useWindowsTerminalCapabilityOwnerKey, which the caller keys by its own host selection. */
  windowsTerminalCapabilityOwnerKey: string
}): { isLocalWindowsHost: boolean; isWindowsTerminalHost: boolean } {
  const capabilityLoadTarget = isWebClient ? { kind: 'local' as const } : runtimeTarget
  const windowsTerminalCapabilities = useWindowsTerminalCapabilities(
    isWebClient || (runtimeTarget.kind === 'local' ? isWindows : runtimeTargetAvailable),
    false,
    windowsTerminalCapabilityOwnerKey,
    capabilityLoadTarget
  )
  const isLocalWindowsHost = isWindowsTerminalCapabilityHost({
    isWindowsRenderer: isWindows,
    isWebClient,
    target: { kind: 'local' },
    hostPlatform:
      isWebClient || runtimeTarget.kind === 'local'
        ? windowsTerminalCapabilities.hostPlatform
        : null
  })
  const isWindowsTerminalHost = isWindowsTerminalCapabilityHost({
    isWindowsRenderer: isWindows,
    isWebClient,
    target: runtimeTarget,
    hostPlatform: windowsTerminalCapabilities.hostPlatform
  })
  return { isLocalWindowsHost, isWindowsTerminalHost }
}
