import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
export const NATIVE_DISCOVERY_CONCURRENCY = 4
export const NATIVE_DISCOVERY_BATCH_SIZE = 16
const nativeDiscoverySlots = new PrioritySemaphore(8)

export async function withNativeDiscoverySlot<T>(read: () => Promise<T>): Promise<T> {
  const release = await nativeDiscoverySlots.acquire(0)
  try {
    return await read()
  } finally {
    release()
  }
}
