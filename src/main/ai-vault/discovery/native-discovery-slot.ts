import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'

const nativeDiscoverySlots = new PrioritySemaphore(8)

export async function withNativeDiscoverySlot<T>(read: () => Promise<T>): Promise<T> {
  const release = await nativeDiscoverySlots.acquire(0)
  try {
    return await read()
  } finally {
    release()
  }
}
