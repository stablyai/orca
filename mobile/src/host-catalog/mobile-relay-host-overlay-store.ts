import AsyncStorage from '@react-native-async-storage/async-storage'
import type { MobileRelayEndpoint } from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import {
  MobileRelayHostOverlaySchema,
  toStoredMobileRelayHostOverlay,
  type MobileRelayHostOverlay
} from './mobile-relay-host-overlay'

export const MOBILE_RELAY_HOST_OVERLAY_STORAGE_KEY = 'orca:mobile-relay:host-overlays:v2'
let overlayMutation: Promise<void> = Promise.resolve()

export function parseMobileRelayHostOverlays(raw: string | null): MobileRelayHostOverlay[] | null {
  if (raw === null) {
    return []
  }
  try {
    const value = JSON.parse(raw) as unknown
    if (!Array.isArray(value)) {
      return null
    }
    return value.flatMap((item) => {
      const result = MobileRelayHostOverlaySchema.safeParse(item)
      return result.success ? [result.data] : []
    })
  } catch {
    return null
  }
}

async function readOverlaysForMutation(): Promise<MobileRelayHostOverlay[]> {
  const overlays = parseMobileRelayHostOverlays(
    await AsyncStorage.getItem(MOBILE_RELAY_HOST_OVERLAY_STORAGE_KEY)
  )
  if (!overlays) {
    // Never rewrite unreadable v2 data as empty; unrelated host edits must preserve relay recovery.
    throw new Error('mobile relay host overlay storage unreadable')
  }
  return overlays
}

async function mutateOverlays(
  update: (overlays: MobileRelayHostOverlay[]) => MobileRelayHostOverlay[]
): Promise<boolean> {
  const mutation = overlayMutation.then(async () => {
    const current = await readOverlaysForMutation()
    const next = update(current)
    // Skip storage for identity-preserving updates.
    if (next === current) {
      return false
    }
    await AsyncStorage.setItem(MOBILE_RELAY_HOST_OVERLAY_STORAGE_KEY, JSON.stringify(next))
    return true
  })
  overlayMutation = mutation.then(
    () => {},
    () => {}
  )
  return mutation
}

export async function waitForMobileRelayOverlayMutations(): Promise<void> {
  await overlayMutation
}

export async function loadMobileRelayHostOverlays(): Promise<MobileRelayHostOverlay[]> {
  await overlayMutation
  return (
    parseMobileRelayHostOverlays(
      await AsyncStorage.getItem(MOBILE_RELAY_HOST_OVERLAY_STORAGE_KEY)
    ) ?? []
  )
}

export function partitionMobileRelayHostRoutingState(
  overlays: readonly MobileRelayHostOverlay[],
  existingHostIds: ReadonlySet<string>
): { relays: Map<string, MobileRelayEndpoint>; orphanHostIds: string[] } {
  const relays = new Map<string, MobileRelayEndpoint>()
  const orphanHostIds: string[] = []
  for (const overlay of overlays) {
    // Older builds may remove base hosts without this namespace; retained overlays must not resurrect them.
    if (!existingHostIds.has(overlay.hostId)) {
      orphanHostIds.push(overlay.hostId)
    } else if (overlay.relay) {
      relays.set(overlay.hostId, overlay.relay)
    }
  }
  return { relays, orphanHostIds }
}

export function saveMobileRelayHostRouting(
  hostId: string,
  relay: MobileRelayEndpoint
): Promise<boolean> {
  const validated = toStoredMobileRelayHostOverlay(hostId, relay)
  return mutateOverlays((overlays) => {
    const index = overlays.findIndex((overlay) => overlay.hostId === hostId)
    if (index === -1) {
      return [...overlays, validated]
    }
    // Skip identical routing writes during repeated resolution; schema-normalized outputs have stable key order.
    if (JSON.stringify(overlays[index]) === JSON.stringify(validated)) {
      return overlays
    }
    const next = overlays.slice()
    next[index] = validated
    return next
  })
}

export function removeMobileRelayHostRouting(hostId: string): Promise<void> {
  return removeMobileRelayHostRoutings([hostId])
}

export async function removeMobileRelayHostRoutings(hostIds: readonly string[]): Promise<void> {
  const targets = new Set(hostIds)
  await mutateOverlays((overlays) => {
    const next = overlays.filter((overlay) => !targets.has(overlay.hostId))
    return next.length === overlays.length ? overlays : next
  })
}
