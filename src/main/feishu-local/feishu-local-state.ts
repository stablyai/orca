import type { FeishuLocalState } from '../../shared/bots/feishu-local'
import type { FeishuConnection } from './feishu-connection'
import { canStoreFeishuSecret } from './feishu-connect-reservation'

/** Reads a bot's connection state once startup restoration has settled. */
export async function readFeishuLocalState(
  restoreFailed: boolean,
  failedRemoval: boolean,
  connection: FeishuConnection | undefined
): Promise<FeishuLocalState> {
  if (restoreFailed) {
    throw new Error('Could not read Feishu bindings')
  }
  if (failedRemoval) {
    return { status: 'disconnect-failed' }
  }
  return (
    (await connection?.state()) ?? ({ status: 'off', qrAvailable: canStoreFeishuSecret() } as const)
  )
}
