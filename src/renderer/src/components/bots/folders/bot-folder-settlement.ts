import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { readFolderLayout } from './bot-sidebar-folders'

// Read the event's edit, since another toggle may already have overwritten localStorage.
export function committedChanges(event: StorageEvent): Map<string, boolean> {
  const changes = new Map<string, boolean>()
  try {
    const before = new Map(
      readFolderLayout(event.oldValue).folders.map(({ id, folded }) => [id, folded])
    )
    for (const { id, folded } of readFolderLayout(
      event.newValue ?? localStorage.getItem(BOT_FOLDER_KEY)
    ).folders) {
      if (before.get(id) !== folded) {
        changes.set(id, folded)
      }
    }
  } catch {
    // A malformed layout cannot confirm a preview.
  }
  return changes
}

const channelName = `${BOT_FOLDER_KEY}.settled`

function openChannel(): BroadcastChannel | undefined {
  try {
    return new BroadcastChannel(channelName)
  } catch {
    return undefined
  }
}

export type FoldResults = {
  settled?: [string, boolean][]
  branches?: [string, string][]
}
export type FoldSettlement = FoldResults & {
  transfer: string
  pending: string[]
  saved: [string, boolean][]
  expired?: true
}
export type Finished = FoldResults & {
  transfer: string
  pending: string[]
  finished: string[]
}

const recent = new Map<string, FoldSettlement>()
let sender: BroadcastChannel | undefined

export function clearSettlements(): void {
  recent.clear()
  sender?.close()
  sender = undefined
}

function savedFolds(): Map<string, boolean> {
  try {
    const layout = readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
    return new Map(layout.folders.map(({ id, folded }) => [id, folded]))
  } catch {
    return new Map()
  }
}

// A failed journal write can precede delivery of the move. Replay only while its departure survives.
export function announceSettledFolds(
  settled: Finished[],
  departures: readonly { transfer: string }[],
  expired: (transfer: string) => boolean
): void {
  const active = new Set(departures.map(({ transfer }) => transfer))
  for (const transfer of recent.keys()) {
    if (!active.has(transfer)) {
      recent.delete(transfer)
    }
  }
  if (!active.size) {
    clearSettlements()
    return
  }
  // An empty replay buffer can still have late readers while the journal is unavailable.
  sender ??= openChannel()
  if (sender) {
    sender.onmessage = ({ data }) => {
      if (typeof data !== 'string') {
        return
      }
      const previous = recent.get(data)
      if (previous) {
        // A late reader may already see a subsequent save. Preserve this move's result.
        const layout = savedFolds()
        sender?.postMessage({
          ...previous,
          saved: previous.saved.map(([id, folded]) => [id, layout.get(id) ?? folded])
        })
      } else if (Number.isFinite(Number(data.split(':')[2])) && expired(data)) {
        sender?.postMessage({ transfer: data, pending: [], saved: [], expired: true })
      }
    }
  }
  if (!settled.length) {
    return
  }
  const current = savedFolds()
  for (const { transfer, pending, finished, settled: results, branches } of settled) {
    const saved = new Map(recent.get(transfer)?.saved)
    for (const id of finished) {
      const fold = current.get(id)
      if (fold !== undefined) {
        saved.set(id, fold)
      }
    }
    const result = {
      transfer,
      pending,
      saved: [...saved],
      ...(results && { settled: results, branches })
    }
    if (!result.saved.length || !active.has(transfer)) {
      continue
    }
    recent.set(transfer, result)
    sender?.postMessage(result)
  }
}

export function validPairs(value: unknown, type: 'boolean' | 'string'): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === 'string' &&
        typeof item[1] === type
    )
  )
}

export function onSettledFolds(
  accept: (result: FoldSettlement, local: ReadonlyMap<string, boolean>) => void
): BroadcastChannel | undefined {
  const channel = openChannel()
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (
        typeof data?.transfer === 'string' &&
        Array.isArray(data.pending) &&
        data.pending.every((id: unknown) => typeof id === 'string') &&
        validPairs(data.saved, 'boolean') &&
        (data.expired === undefined ||
          (data.expired === true &&
            Number.isFinite(Number(data.transfer.split(':')[2])) &&
            data.pending.length === 0 &&
            data.saved.length === 0 &&
            data.settled === undefined &&
            data.branches === undefined)) &&
        (data.settled === undefined || validPairs(data.settled, 'boolean')) &&
        (data.branches === undefined || validPairs(data.branches, 'string'))
      ) {
        accept(data, savedFolds())
      }
    }
  }
  return channel
}
