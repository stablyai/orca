import type { FeishuSetup } from '../../shared/bots/feishu-local'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { listProfiles } from './feishu-cli'
import type { FeishuReservation } from './feishu-inbox-bindings'

/** Builds the binding row without touching the database; the caller aborts before inserting it. */
export async function reserveFeishuSetup(
  setup: FeishuSetup,
  options: { awaitPairing?: boolean; signal?: AbortSignal }
): Promise<FeishuReservation> {
  if ('profile' in setup) {
    const profile = (await listProfiles()).find((p) => p.name === setup.profile)
    if (!profile) {
      throw new Error('The Feishu profile is unavailable')
    }
    return {
      ...profile,
      dmAllowlist: setup.dmAllowlist ?? []
    }
  }
  options.signal?.throwIfAborted()
  const store = getSecretStore()
  const sealing = store.describeSealing?.()
  if (!sealing || sealing.kind === 'none' || !store.isEncryptionAvailable()) {
    throw new Error('Protected credential storage is unavailable on this host')
  }
  const encrypted = await (store.encryptStringAsync?.(setup.appSecret) ??
    store.encryptString(setup.appSecret))
  return {
    appId: setup.appId,
    sealedSecret: encrypted.toString('base64'),
    dmAllowlist: setup.dmAllowlist ?? [],
    ...(setup.group ? { group: setup.group } : {}),
    ...(options.awaitPairing ? { awaitingPair: true } : {})
  }
}
