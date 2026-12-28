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

export type FoldSettlement = { transfer: string; failed?: string; pending: string[] }

// Only an explicit failure can withdraw a candidate. Successful writes arrive through storage.
export function announceSettledFolds(settled: FoldSettlement[]): void {
  if (!settled.length) {
    return
  }
  const channel = openChannel()
  try {
    channel?.postMessage(settled)
  } finally {
    channel?.close()
  }
}

export function onSettledFolds(
  accept: (result: FoldSettlement) => void
): BroadcastChannel | undefined {
  const channel = openChannel()
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (!Array.isArray(data)) {
        return
      }
      for (const result of data) {
        if (
          typeof result?.transfer === 'string' &&
          (result.failed === undefined || typeof result.failed === 'string') &&
          Array.isArray(result.pending) &&
          result.pending.every((id: unknown) => typeof id === 'string')
        ) {
          accept(result)
        }
      }
    }
  }
  return channel
}
