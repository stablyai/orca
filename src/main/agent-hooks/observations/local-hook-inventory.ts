import { getLocalPtyBackendId } from '../../../shared/terminal/pty/lifecycle/pty-backend-id'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import {
  createLocalPtyInventoryReader,
  type LocalPtyInventoryReader
} from './local-tmux-managed-pty'

type Owner = Pick<IPtyProvider, 'listProcesses'>
type Options = {
  getPtyId: (paneKey: string) => string | undefined | null
  getStandard: () => Owner
  getRex: () => Owner | undefined
}

/** Known panes need only their own authenticated inventory. An unmapped spawn pane
 * still needs a complete snapshot to establish a unique owner across both backends. */
export function createLocalHookInventoryReader(options: Options): LocalPtyInventoryReader {
  const readers = new WeakMap<Owner, LocalPtyInventoryReader>()
  let combined: { standard: Owner; rex?: Owner; read: LocalPtyInventoryReader } | undefined

  const readerFor = (owner: Owner) => {
    let reader = readers.get(owner)
    if (!reader) {
      reader = createLocalPtyInventoryReader({
        getPtyId: options.getPtyId,
        listProcesses: () => owner.listProcesses()
      })
      readers.set(owner, reader)
    }
    return reader
  }

  return async (paneKey, lookup) => {
    const id = options.getPtyId(paneKey)
    if (id) {
      const getOwner = getLocalPtyBackendId(id) === 'rex' ? options.getRex : options.getStandard
      const owner = getOwner()
      if (!owner) {
        return null
      }
      const row = await readerFor(owner)(paneKey, lookup).catch(() => null)
      return getOwner() === owner && options.getPtyId(paneKey) === id ? row : null
    }
    if (!lookup?.bySpawnPaneKey) {
      return null
    }
    const standard = options.getStandard()
    const rex = options.getRex()
    if (!combined || combined.standard !== standard || combined.rex !== rex) {
      combined = {
        standard,
        rex,
        read: createLocalPtyInventoryReader({
          getPtyId: options.getPtyId,
          listProcesses: async () =>
            (
              await Promise.all([standard.listProcesses(), ...(rex ? [rex.listProcesses()] : [])])
            ).flat()
        })
      }
    }
    const row = await combined.read(paneKey, lookup).catch(() => null)
    return options.getStandard() === standard &&
      options.getRex() === rex &&
      options.getPtyId(paneKey) === id
      ? row
      : null
  }
}
