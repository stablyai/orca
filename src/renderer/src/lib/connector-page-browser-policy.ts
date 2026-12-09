import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

export type ConnectorPageReturn = 'paste' | 'cloud' | 'loopback' | 'host-session'
export type ConnectorBrowser = 'regular' | 'local' | 'paired'

/** The first choice is the default. A host-bound return needs the bot's own browser. */
export function connectorBrowserChoices(
  returnKind: ConnectorPageReturn,
  {
    hostId,
    pairedFallback,
    pairedPrefersRegular,
    googleBacked
  }: {
    hostId: ExecutionHostId
    pairedFallback?: boolean
    pairedPrefersRegular?: boolean
    googleBacked?: boolean
  }
): ConnectorBrowser[] {
  if (returnKind === 'host-session') {
    return ['paired']
  }
  if (googleBacked) {
    return ['regular']
  }
  if (hostId === 'local') {
    return ['regular', 'local']
  }
  if (returnKind === 'loopback') {
    return pairedFallback
      ? pairedPrefersRegular
        ? ['regular', 'paired']
        : ['paired', 'regular']
      : ['paired']
  }
  return ['regular', 'local', 'paired']
}
