import { stat } from 'node:fs/promises'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../shared/agent-session/agent-session-attachments'
import { connectorImageLabels } from '../../shared/connector-attachment-positions'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import type { NativeChatBlock } from '../../shared/native-chat/native-chat-types'
import type { EarlierImageSpace } from './connector-asker-images'

const probes = new PrioritySemaphore(8)
const CARRY_IMAGE_BUDGET_MS = 250

/** Unavailable size information only stops the new earlier images. Returned cards go on as usual. */
export async function reservedCarriedImages(
  blocks: readonly NativeChatBlock[],
  signal: AbortSignal
): Promise<EarlierImageSpace> {
  const paths = blocks.flatMap((block) => (block.type === 'image-ref' ? [block.path] : []))
  const positions = new Map<string, number>()
  if (paths.length === 0) {
    return { count: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT, bytes: 0, positions }
  }
  for (const block of blocks) {
    if (block.type === 'text') {
      connectorImageLabels(block.text, (fileId, position) => {
        if (position >= 1 && position <= paths.length) {
          positions.set(fileId, position)
        }
      })
    }
  }

  const bounded = AbortSignal.any([signal, AbortSignal.timeout(CARRY_IMAGE_BUDGET_MS)])
  const sizes = new Map<string | undefined, Promise<number>>()
  const bytes = await Promise.all(
    paths.map((path) => {
      let size = sizes.get(path)
      if (!size) {
        size = path ? pathSize(path, bounded) : Promise.resolve(Infinity)
        sizes.set(path, size)
      }
      return size
    })
  )
  return {
    count: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - paths.length,
    bytes: bytes.reduce((total, size) => total + size, 0),
    positions
  }
}

function pathSize(path: string, signal: AbortSignal): Promise<number> {
  const read = probes.acquire(0, signal).then(async (release) => {
    try {
      signal.throwIfAborted()
      const info = await stat(path)
      return info.isFile() ? info.size : Infinity
    } finally {
      release()
    }
  })
  return waitForPromiseWithSignal(read, signal).catch(() => Infinity)
}
