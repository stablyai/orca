import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  createPairedE2EEKemHostStore,
  forgetPairedE2EEKemAfterRefusal,
  observePairedE2EEKemStatus,
  pairedE2EEKemOffer
} from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-kem-hosts'
import type { RpcClient } from '../rpc/rpc-client-contract'

const STORAGE_KEY = 'orca:e2ee-kem-hosts'

export const MOBILE_E2EE_KEM_HOSTS = createPairedE2EEKemHostStore({
  load: async () => {
    const raw = await AsyncStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return []
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  },
  save: (hosts) => AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(hosts))
})

export const mobileE2EEKemOffer = (hostPublicKeyB64: string) =>
  pairedE2EEKemOffer(MOBILE_E2EE_KEM_HOSTS, hostPublicKeyB64)

export const forgetMobileE2EEKemAfterRefusal = (hostPublicKeyB64: string, offered: boolean) =>
  forgetPairedE2EEKemAfterRefusal(MOBILE_E2EE_KEM_HOSTS, hostPublicKeyB64, offered)

/** Relay failures carry no hello-refusal code, so any failure before ready drops the record; the next status re-learns it. */
export function mobileE2EEKemRefusalTracker(hostPublicKeyB64: string) {
  let ready = false
  const offer = mobileE2EEKemOffer(hostPublicKeyB64)
  return {
    offer,
    readyAccepted: () => {
      ready = true
    },
    failed: () => {
      if (!ready) {
        forgetMobileE2EEKemAfterRefusal(hostPublicKeyB64, offer !== undefined)
      }
    }
  }
}

/** Records the host's hybrid ML-KEM support from status replies on its pinned E2EE channel. */
export function observeMobileE2EEKemStatus<C extends Pick<RpcClient, 'sendRequest'>>(
  client: C,
  hostPublicKeyB64: string
): C {
  const sendRequest = client.sendRequest.bind(client)
  client.sendRequest = (method, params, options) => {
    const reply = sendRequest(method, params, options)
    // A relayed status (envelope.executionHost) describes another host, not this pinned one.
    if (method === 'status.get' && !(options?.envelope && 'executionHost' in options.envelope)) {
      void reply.then(
        (response) =>
          observePairedE2EEKemStatus(MOBILE_E2EE_KEM_HOSTS, hostPublicKeyB64, method, response),
        () => {}
      )
    }
    return reply
  }
  return client
}
