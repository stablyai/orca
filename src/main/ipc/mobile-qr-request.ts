import { resolveAdvertisedPairingEndpoint } from '../runtime/rpc/server/pairing/network/pairing-endpoint'
import { RELAY_PAIRING_REQUEST_SUPERSEDED } from '../runtime/rpc/server/runtime-rpc-pairing-types'
import type { MobilePairingConnectionMode } from '../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'

type MobileQrRequest = {
  address?: string
  connectionMode?: MobilePairingConnectionMode
  /** Relay only: false advertises no direct address, so the listener stays on loopback. */
  localPath?: boolean
  rotate?: boolean
  rotateFromDeviceId?: string
}

const unavailable = { available: false as const }

// A lookup can finish after the next choice and rotate away the code on screen.
export function coordinateMobileQrRequests<
  Result extends { available: boolean; endpoint?: string | null }
>(mint: (args: MobileQrRequest, isCurrent: () => boolean) => Promise<Result>) {
  type Choice = {
    sender: number
    args: MobileQrRequest
    pending: boolean
    result: Promise<Result | typeof unavailable>
  }
  let latest: Choice | undefined
  let revision = 0
  let waiters = 0
  let readers = 0
  return async (event: { sender: { id: number } }, options?: MobileQrRequest) => {
    readers++
    let entry: Choice | undefined
    try {
      const args = options ?? {}
      const sender = event.sender.id
      const local = args.connectionMode === 'local-only'
      const relay = !local && args.localPath === false
      const samePolicy = (choice: Choice) =>
        local
          ? choice.args.connectionMode === 'local-only'
          : choice.args.connectionMode !== 'local-only' &&
            relay === (choice.args.localPath === false)
      const superseded = local ? unavailable : RELAY_PAIRING_REQUEST_SUPERSEDED
      async function replacement(): Promise<Result | typeof unavailable> {
        const next = latest
        if (!next || next.sender === sender || !samePolicy(next)) {
          return superseded
        }
        if (relay || args.address == null || args.address === next.args.address) {
          return next.result
        }
        if (next.args.address != null) {
          return superseded
        }
        // A second window's default interface may be this window's pinned endpoint.
        const offer = await next.result
        if (!('endpoint' in offer) || !offer.endpoint) {
          return superseded
        }
        const expected = resolveAdvertisedPairingEndpoint(offer.endpoint, args.address)
        return expected.ok && expected.endpoint === offer.endpoint ? offer : superseded
      }
      const prior = latest
      const compatible = prior && samePolicy(prior)
      // A local-only validation must not cancel an overlapping refresh of the same device.
      const wantsRotation = args.rotate || args.rotateFromDeviceId != null
      const replacing = prior?.args.rotate || prior?.args.rotateFromDeviceId != null
      const reuse =
        compatible && !wantsRotation && (local || (!!args.address && !!prior.args.address))
      if (prior?.pending && compatible) {
        const canShare =
          prior.args.rotate ||
          !wantsRotation ||
          (args.rotateFromDeviceId != null &&
            args.rotateFromDeviceId === prior.args.rotateFromDeviceId)
        // Two omitted addresses can resolve to different interfaces after a refresh.
        if (canShare && (relay || (args.address != null && args.address === prior.args.address))) {
          const shared = await prior.result
          return shared.available || prior === latest ? shared : await replacement()
        }
        if (!args.rotate && replacing) {
          const validating = !wantsRotation && args.address != null
          let waitingFor = revision
          const ticket = reuse || validating ? waiters : ++waiters
          await prior.result.catch(() => undefined)
          // A manual check queued behind a refresh must let it publish before checking the address.
          if (
            validating &&
            ticket === waiters &&
            latest !== prior &&
            latest?.args.rotateFromDeviceId &&
            samePolicy(latest)
          ) {
            waitingFor = revision
            await latest.result.catch(() => undefined)
          }
          if (revision !== waitingFor || (!reuse && ticket !== waiters)) {
            // Let the newest waiter on this rotation register its choice before joining it.
            await Promise.resolve()
            return await replacement()
          }
        }
      }
      const id = reuse ? revision : ++revision
      // A policy change can still resolve to the same reach, which would silently drop a refresh.
      let request = args
      if (!compatible && prior?.pending) {
        if (prior.args.rotate) {
          request = { ...args, rotate: true }
        } else if (!wantsRotation && prior.args.rotateFromDeviceId != null) {
          request = { ...args, rotateFromDeviceId: prior.args.rotateFromDeviceId }
        }
      }
      const result = mint(request, () => id === revision).then((offer) =>
        id === revision ? offer : replacement()
      )
      entry = { sender, args: request, pending: true, result }
      latest = entry
      return await result
    } finally {
      if (entry) {
        entry.pending = false
      }
      if (--readers === 0) {
        latest = undefined
      }
    }
  }
}
