import type { RpcContext } from '../../runtime/rpc/core'

// A workspace grant permits invocation, not control over another device's retry barrier.
export function mcpAppReceiptDevice({
  callerScope: scope,
  clientKind,
  pairedDeviceId
}: Pick<RpcContext, 'callerScope' | 'clientKind' | 'pairedDeviceId'>): string | undefined {
  const mobile = clientKind === 'mobile' || scope?.kind === 'mobile'
  const shared = scope?.kind === 'bot-share' && scope.viewedBy !== 'owner'
  const browser = scope?.kind === 'runtime-paired' && scope.browser
  if (!mobile && !shared && !browser) {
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
  return mobile ? pairedDeviceId : JSON.stringify(['browser', pairedDeviceId])
}
