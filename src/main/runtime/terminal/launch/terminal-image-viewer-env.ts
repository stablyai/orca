import { TERMINAL_IMAGE_VIEWER_CAPABILITY } from '../../../../shared/terminal/images/terminal-image-viewer-capability'
import { ORCA_TERMINAL_IMAGE_VIEWER_ENV } from '../../../../shared/terminal/images/terminal-image-protocol'
import { getActiveRpcCaller } from '../../rpc/callers/active-call'
import type { RpcContext } from '../../rpc/core'

const MAX_TRACKED_TERMINAL_VIEWERS = 10_000
const terminalViewerSupport = new Map<string, boolean>()

/** A paired viewer's terminals keep its image capability, so a CLI run inside one launches for that viewer. */
export function noteTerminalViewerSupport(
  handle: string | null | undefined,
  env: Readonly<Record<string, string>> | undefined
): void {
  if (!handle || getActiveRpcCaller()?.kind !== 'paired-device') {
    return
  }
  const viewer = env?.[ORCA_TERMINAL_IMAGE_VIEWER_ENV]
  if (viewer === undefined) {
    return
  }
  terminalViewerSupport.delete(handle)
  terminalViewerSupport.set(handle, viewer === '1')
  if (terminalViewerSupport.size > MAX_TRACKED_TERMINAL_VIEWERS) {
    const oldest = terminalViewerSupport.keys().next().value
    if (oldest !== undefined) {
      terminalViewerSupport.delete(oldest)
    }
  }
}

export function terminalImageViewerSupported(
  context: Pick<
    RpcContext,
    'caller' | 'clientKind' | 'clientId' | 'pairedDeviceId' | 'connectionId' | 'clientCapabilities'
  >,
  callerTerminalHandle?: string
): boolean | undefined {
  if (context.caller?.kind === 'desktop') {
    return undefined
  }
  if (
    context.caller?.kind === 'local-cli' &&
    context.clientKind === undefined &&
    context.clientId === undefined &&
    context.pairedDeviceId === undefined &&
    context.connectionId === undefined
  ) {
    return callerTerminalHandle === undefined
      ? undefined
      : terminalViewerSupport.get(callerTerminalHandle)
  }
  return (
    context.caller?.kind === 'paired-device' &&
    context.clientKind === 'runtime' &&
    context.clientCapabilities?.includes(TERMINAL_IMAGE_VIEWER_CAPABILITY) === true
  )
}
