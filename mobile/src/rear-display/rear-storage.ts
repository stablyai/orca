import { randomUUID } from 'expo-crypto'
import { Directory, File, Paths } from 'expo-file-system'
import { processDeviceStore } from '../device-store/device-store'
import { setHostActionListener } from '../host-catalog/host-action'
import { hostListMutationsSettled } from '../host-catalog/host-list-mutation-queue'
import { isHostUserDisconnected } from '../host-catalog/host-user-disconnect'
import { deriveHostCacheKey } from '../mobile-web-shell/generations/host-cache-key'
import {
  encodeRearReading,
  readRearReading,
  type RearReading,
  type RearSummary
} from './rear-cache'

const usage = 'rear.usage.v1'
const tasks = 'rear.tasks.v1'
const controls = new Directory(Paths.document, 'orca-board-controls')
const control = (hostId: string) => new File(controls, deriveHostCacheKey(hostId))

export type RearSource = { hostId: string; session: string }

// Only the front process writes these markers. Directory observation also works while the
// rear activity remains resumed. A missing marker is an existing, pre-upgrade pairing.
export function rearSession(hostId: string): string | null {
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

export function followHostActions() {
  setHostActionListener(async (action, hostId) => {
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
      if (action === 'connect' && rearSession(hostId) !== null) {
        return
      }
      const file = control(hostId)
      // Rotate the session before deleting data. An in-flight write from the old connection
      // can never be read by a re-pairing, even if the OS kills either process mid-delete.
      file.write(action === 'disconnect' ? 'paused' : randomUUID())
      if (action !== 'connect') {
        void clearRearReadings(hostId)
      }
    } catch {
      // Storage availability must never prevent the paired client from disconnecting.
    }
  })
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

async function clearRearReadings(hostId: string) {
  await processDeviceStore()
    .write(hostId, 'cache', [
      { key: usage, value: null },
      { key: tasks, value: null }
    ])
    .catch(() => undefined)
}

const keyOf = (kind: RearSummary['kind']) => (kind === 'usage' ? usage : tasks)

export async function readRearCache(source: RearSource, kind: RearSummary['kind']) {
  const result = await processDeviceStore().read(source.hostId, 'cache', [keyOf(kind)])
  if (result.status !== 'ok' || rearSession(source.hostId) !== source.session) {
    return null
  }
  return readRearReading(result.values[0], source.session, kind, Date.now())
}

export async function saveRearCache(
  source: RearSource,
  kind: RearSummary['kind'],
  value: RearReading | null
) {
  if (rearSession(source.hostId) !== source.session) {
    return
  }
  await processDeviceStore().write(source.hostId, 'cache', [
    { key: keyOf(kind), value: encodeRearReading(value) }
  ])
}
