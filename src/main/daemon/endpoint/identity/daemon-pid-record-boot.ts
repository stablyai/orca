import { readSystemBootId } from '../../../system/system-boot'

/** A process cannot outlive its boot, so a record stamped in another boot names no live process. */
export async function recordedInAnotherBoot(recorded: {
  bootId?: string | null
}): Promise<boolean> {
  if (!recorded.bootId) {
    return false
  }
  const current = await readSystemBootId()
  return current !== null && current !== recorded.bootId
}
