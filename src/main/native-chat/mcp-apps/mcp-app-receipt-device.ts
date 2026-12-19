import type { RpcContext } from '../../runtime/rpc/core'

// A workspace grant permits invocation, not control over another device's retry barrier.
export function mcpAppReceiptDevice({
  callerScope: scope,
  caller,
  clientKind,
  pairedDeviceId
}: Pick<RpcContext, 'callerScope' | 'caller' | 'clientKind' | 'pairedDeviceId'>):
  | string
  | undefined {
  const mobile = clientKind === 'mobile' || scope?.kind === 'mobile'
  const shared = scope?.kind === 'bot-share' && scope.viewedBy !== 'owner'
  const browser = scope?.kind === 'runtime-paired' && scope.browser
  const paired = scope?.kind === 'runtime-paired' || (!scope && caller?.kind === 'paired-device')
  if (!mobile && !shared && !paired) {
    return undefined
  }
  if (!pairedDeviceId) {
    throw new Error('A paired device is required.')
  }
  if (shared) {
    return JSON.stringify([
      scope.kind,
      scope.botId,
      scope.accountId,
      scope.viewedBy,
      pairedDeviceId
    ])
  }
  return mobile ? pairedDeviceId : JSON.stringify([browser ? 'browser' : 'runtime', pairedDeviceId])
}
