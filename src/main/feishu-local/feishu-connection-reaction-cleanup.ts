import { clearFeishuAckReactions } from './feishu-reactions'
import type { FeishuStore } from './feishu-store-ops'
import type { FeishuTransport } from './feishu-transport'

export async function clearConnectionReactions(
  transport: Promise<FeishuTransport> | undefined,
  inbox: FeishuStore,
  account: string
): Promise<void> {
  const api = transport ? await transport.catch(() => undefined) : undefined
  if (!api) {
    const [candidate] = await inbox.reactionCandidates(account, Number.MAX_SAFE_INTEGER, 1)
    if (candidate) {
      throw new Error('Feishu reactions could not be removed')
    }
    return
  }
  if (await clearFeishuAckReactions(api, inbox, account, Number.MAX_SAFE_INTEGER, 32, true)) {
    throw new Error('Feishu reactions could not be removed')
  }
}
