import { stat } from 'node:fs/promises'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../shared/agent-session/agent-session-attachments'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import type { NativeChatBlock } from '../../shared/native-chat/native-chat-types'
import type { AgentJournalConnectorImage } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import type { EarlierImageSpace } from './connector-asker-images'

const CARRY_IMAGE_BUDGET_MS = 250
const MAX_ACTIVE_STATS = 8
const pathSize = carriedImageSizer(stat)

/** Unavailable size information only stops the new earlier images. Returned cards go on as usual. */
export function reservedCarriedImages(
  blocks: readonly NativeChatBlock[],
  identities: readonly AgentJournalConnectorImage[],
  signal: AbortSignal,
  sizeOf = pathSize
): EarlierImageSpace {
  const paths: (string | undefined)[] = []
  const positions = new Map<string, number>()
  const ids = new Map(identities.map(({ path, fileId }) => [path, fileId]))
  for (const block of blocks) {
    if (block.type === 'image-ref') {
      paths.push(block.path)
      const fileId = block.path ? ids.get(block.path) : undefined
      if (fileId) {
        positions.set(fileId, paths.length)
      }
    }
  }
  if (paths.length === 0) {
    return { count: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT, positions, measureBytes: async () => 0 }
  }

  return {
    count: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - paths.length,
    positions,
    measureBytes: async () => {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(CARRY_IMAGE_BUDGET_MS)])
      const sizes = new Map<string, number>()
      let total = 0
      for (const path of paths) {
        if (!path) {
          return Infinity
        }
        const bytes = sizes.get(path) ?? (await sizeOf(path, bounded))
        if (!Number.isFinite(bytes)) {
          return Infinity
        }
        sizes.set(path, bytes)
        total += bytes
      }
      return total
    }
  }
}

/** No pending queue: optional early images fall back while all sizes are being read. */
export function carriedImageSizer(
  read: (path: string) => Promise<{ size: number; isFile(): boolean }>
) {
  let active = 0
  return (path: string, signal: AbortSignal): Promise<number> => {
    if (active >= MAX_ACTIVE_STATS || signal.aborted) {
      return Promise.resolve(Infinity)
    }
    active += 1
    const size = read(path)
      .then((info) => (info.isFile() ? info.size : Infinity))
      .finally(() => {
        active -= 1
      })
    return waitForPromiseWithSignal(size, signal).catch(() => Infinity)
  }
}
