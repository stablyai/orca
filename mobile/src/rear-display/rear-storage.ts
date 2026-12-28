import { randomUUID } from 'expo-crypto'
import { Directory, File, Paths } from 'expo-file-system'
import { processDeviceStore } from '../device-store/device-store'
import { setHostActionListener } from '../host-catalog/host-action'
import { hostListMutationsSettled } from '../host-catalog/host-list-mutation-queue'
import { isHostUserDisconnected } from '../host-catalog/host-user-disconnect'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { deriveHostCacheKey } from '../mobile-web-shell/generations/host-cache-key'
import {
  encodeRearReading,
  readRearReading,
  rearCacheKey,
  rearSource,
  type RearSource,
  type RearReading,
  type RearSummary
} from './rear-cache'

const controls = new Directory(Paths.document, 'orca-board-controls')
const control = (hostId: string) => new File(controls, deriveHostCacheKey(hostId))
const account = new File(controls, 'account')

// Only the front process writes these markers. Directory observation also works while the
// rear activity remains resumed. A missing marker is an existing, pre-upgrade pairing.
function rearMarker(hostId: string): string | null {
  try {
    const file = control(hostId)
    if (!file.exists) {
      return 'initial'
    }
    const value = file.textSync()
    return /^[0-9a-f-]{36}$/.test(value) ? value : null
  } catch {
    return null
  }
}

function matchesSignIn(openedBy: string): boolean {
  try {
    return !account.exists || account.textSync() === deriveHostCacheKey(openedBy)
  } catch {
    return false
  }
}

export function catalogSource(host: HostCatalogEntry) {
  if (
    host.userDisconnected ||
    host.credentialStatus === 'missing' ||
    (host.openedBy && !matchesSignIn(host.openedBy))
  ) {
    return null
  }
  // A temporary keychain error hides the client, but does not retire this
  // pairing's cache. Only connectable profiles enter the board's live sources.
  const marker = rearMarker(host.id)
  return marker ? rearSource(host, marker) : null
}

export function currentSource(source: RearSource) {
  return rearMarker(source.hostId) === source.marker
}

export function followHostActions() {
  setHostActionListener(
    async (action, hostId) => {
      try {
        if (action === 'connect' || action === 'replace') {
          // The other process will read the catalog as soon as the new marker appears.
          await hostListMutationsSettled()
          if (isHostUserDisconnected(hostId)) {
            return
          }
        }
        controls.create({ intermediates: true, idempotent: true })
        if (action === 'select-usage') {
          new File(controls, 'selection').write(randomUUID())
          return
        }
        if (action === 'connect' && rearMarker(hostId) !== null) {
          return
        }
        const file = control(hostId)
        file.write(action === 'disconnect' ? 'paused' : randomUUID())
      } catch {
        // Storage availability must never prevent the paired client from disconnecting.
      }
    },
    (publicKey) => {
      try {
        controls.create({ intermediates: true, idempotent: true })
        // An in-memory sign-out holds even when writing the account to the keychain fails.
        account.write(publicKey ? deriveHostCacheKey(publicKey) : 'signed-out')
      } catch {
        // Catalog polling independently checks the stored account.
      }
    }
  )
}

export function watchRearControls(onChange: (selectionOnly: boolean) => void) {
  try {
    controls.create({ intermediates: true, idempotent: true })
    const subscription = controls.watch(({ target }) => onChange(target.name === 'selection'))
    return () => subscription.remove()
  } catch {
    // The catalog poll also checks the durable markers.
    return undefined
  }
}

// The board is the only writer. A delayed cleanup cannot touch the next pairing's files.
export function retireRearReadings(source: RearSource) {
  void processDeviceStore()
    .write(source.hostId, 'cache', [
      { key: rearCacheKey(source, 'usage'), value: null },
      { key: rearCacheKey(source, 'tasks'), value: null }
    ])
    .catch(() => undefined)
}

export async function readRearCache(source: RearSource, kind: RearSummary['kind']) {
  const store = processDeviceStore()
  await store.open()
  const result = await store.read(source.hostId, 'cache', [rearCacheKey(source, kind)])
  if (result.status !== 'ok' || !currentSource(source)) {
    return null
  }
  return readRearReading(result.values[0], source.session, kind, Date.now())
}

export async function saveRearCache(
  source: RearSource,
  kind: RearSummary['kind'],
  value: RearReading | null
) {
  const store = processDeviceStore()
  if ((await store.open()) !== 'ready' || !currentSource(source)) {
    return false
  }
  const result = await store.write(source.hostId, 'cache', [
    { key: rearCacheKey(source, kind), value: encodeRearReading(value) }
  ])
  return result.written
}
