// The owner's first code makes them the only person this bot answers, and drops what the previous
// owner was owed: those replies belong to a conversation the new owner never had.
import type { WeComBotCredential, WeComCredentialStore } from './wecom-credential-store'
import type { WeComStateStore } from './wecom-state-store'

export type WeComOwnerPairingDeps = {
  credentialStore: WeComCredentialStore
  stateStore: WeComStateStore
  /** The live credential the host holds, if the bot is connected right now. */
  onCredentialUpdated?: (wecomBotId: string, credential: WeComBotCredential) => void
  /** The previous owner's owed replies were dropped: their receipts go with them. */
  onRepliesDropped?: (wecomBotId: string) => void
  onOwnerPaired?: (owner: {
    wecomBotId: string
    botId: string
    ownerWecomUserId: string
  }) => Promise<void> | void
  onStateChanged?: () => void
}

export async function pairWeComOwner(
  deps: WeComOwnerPairingDeps,
  credential: WeComBotCredential,
  senderUserId: string
): Promise<void> {
  const updated = await deps.credentialStore.updateBot(
    credential.wecomBotId,
    {
      ownerWecomUserId: senderUserId,
      jobs: []
    },
    (current) =>
      !current.ownerWecomUserId &&
      current.botId === credential.botId &&
      current.installationId === credential.installationId
  )
  if (!updated) {
    return
  }
  deps.onCredentialUpdated?.(credential.wecomBotId, updated)
  deps.stateStore.purgeBot(credential.wecomBotId)
  deps.onRepliesDropped?.(credential.wecomBotId)
  await deps.onOwnerPaired?.({
    wecomBotId: credential.wecomBotId,
    botId: credential.botId,
    ownerWecomUserId: senderUserId
  })
  deps.onStateChanged?.()
}
