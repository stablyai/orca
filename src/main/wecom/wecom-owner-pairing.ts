import { changeConnection } from '../bots/bot-connector-mutations'
import type { WeComHostServiceDeps } from './wecom-host-service-types'
import type { LiveBot } from './wecom-status'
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
      jobs: [],
      receipts: []
    },
    (current) =>
      !current.ownerWecomUserId &&
      current.botId === credential.botId &&
      current.installationId === credential.installationId
  )
  if (!updated) {
    throw new Error('wecom_binding_changed')
  }
  deps.onCredentialUpdated?.(credential.wecomBotId, updated)
  deps.stateStore.purgeBot(credential.wecomBotId)
  deps.onRepliesDropped?.(credential.wecomBotId)
  deps.onStateChanged?.()
  // The owner is committed. A catalog outage must not free the consumed pairing code.
  try {
    await deps.onOwnerPaired?.({
      wecomBotId: credential.wecomBotId,
      botId: credential.botId,
      ownerWecomUserId: senderUserId
    })
  } catch {
    console.warn('[wecom] owner saved; catalog repair pending')
  }
}

export function ownerPairing(
  deps: WeComHostServiceDeps,
  credentialStore: WeComCredentialStore,
  stateStore: WeComStateStore,
  liveBots: Map<string, LiveBot>,
  clear: (id: string) => void
): WeComOwnerPairingDeps {
  return {
    credentialStore,
    stateStore,
    onCredentialUpdated: (wecomBotId, updated) => {
      const live = liveBots.get(wecomBotId)
      if (live) {
        live.credential = updated
      }
    },
    onRepliesDropped: clear,
    onOwnerPaired: async (paired) => {
      await deps.onOwnerPaired?.(paired)
      if (!deps.reconcileBinding) {
        return
      }
      try {
        await deps.reconcileBinding(paired)
      } catch {
        console.warn('[wecom] retrying owner catalog update')
        await deps.reconcileBinding(paired)
      }
    },
    ...(deps.onStateChanged ? { onStateChanged: deps.onStateChanged } : {})
  }
}

export function pairCurrentOwner(
  live: ReadonlyMap<string, LiveBot>,
  deps: WeComOwnerPairingDeps,
  expected: WeComBotCredential,
  sender: string
): Promise<void> {
  return changeConnection(expected.botId, expected.wecomBotId, async () => {
    const current = live.get(expected.wecomBotId)?.credential
    // A rotated Secret can replace the socket while the same installation is waiting to pair.
    if (
      !current ||
      current.botId !== expected.botId ||
      current.installationId !== expected.installationId ||
      current.ownerWecomUserId
    ) {
      throw new Error('wecom_binding_changed')
    }
    await pairWeComOwner(deps, current, sender)
  })
}
