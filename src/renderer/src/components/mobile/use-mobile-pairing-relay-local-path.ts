import { useAppStoreKey } from '@/store/use-app-store-keys'

/** Relay pairing also offers a Wi‑Fi/Tailscale path unless the user turned it off. */
export function useMobilePairingRelayLocalPath(): boolean {
  return useAppStoreKey('settings', (settings) => settings?.mobilePairingRelayLocalPath !== false)
}
