import type { FeishuLocalState } from '../../shared/bots/feishu-local'
import type { FeishuConnection } from './feishu-connection'
import { canStoreFeishuSecret } from './feishu-connect-reservation'

/** Reads a bot's connection state after startup and any failed removals settle. */
export async function readFeishuLocalState(
  opening: Promise<void>,
  restoreFailed: boolean,
  failedRemoval: boolean,
  connection: FeishuConnection | undefined
): Promise<FeishuLocalState> {
  await opening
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
