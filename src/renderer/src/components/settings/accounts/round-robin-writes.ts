// Both dialogs replace the entire policy map, and neither owns the lifetime of an IPC write.
let pending = false
const listeners = new Set<() => void>()

export function subscribeRoundRobinWrite(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const roundRobinWritePending = () => pending

function publish(value: boolean): void {
  pending = value
  for (const listener of listeners) {
    listener()
  }
}

export async function writeRoundRobinSettings(write: () => Promise<void> | void): Promise<void> {
  if (pending) {
    return
  }
  publish(true)
  try {
    await write()
  } finally {
    publish(false)
  }
}
