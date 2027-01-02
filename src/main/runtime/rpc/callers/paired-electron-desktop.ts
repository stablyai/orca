import { BROWSER_CLIENT_HOST_REQUEST_CAPABILITY } from '#shared/browser/client-hosting/browser-client-host-request-protocol'
import type { RpcCallerScope } from './rpc-caller-scope'

/** Only a transport-proven paired Electron desktop: never a paired server or CLI, web, delegated, mobile or bot-share. */
export function isPairedElectronDesktop(context: {
  clientKind?: 'mobile' | 'runtime'
  pairedDeviceId?: string
  pairedDeviceParentId?: string
  callerScope?: RpcCallerScope
  clientCapabilities?: readonly string[]
}): boolean {
  return (
    context.clientKind === 'runtime' &&
    Boolean(context.pairedDeviceId) &&
    context.pairedDeviceParentId === undefined &&
    context.callerScope?.kind !== 'bot-share' &&
    !(context.callerScope?.kind === 'runtime-paired' && context.callerScope.browser === true) &&
    context.clientCapabilities?.includes(BROWSER_CLIENT_HOST_REQUEST_CAPABILITY) === true
  )
}
