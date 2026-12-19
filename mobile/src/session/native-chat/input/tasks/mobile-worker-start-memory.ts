import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  readWorkerStartMemory,
  rememberWorkerStart
} from '../../../../../../src/shared/orchestration/fleet-dashboard/worker-start-choices'

// Where each chat last started a worker, so its next New worker opens on the same host and agent.
const STORAGE_KEY = 'orca:workerStartChoice'

async function read() {
  try {
    return readWorkerStartMemory(JSON.parse((await AsyncStorage.getItem(STORAGE_KEY)) ?? 'null'))
  } catch {
    return {}
  }
}

export async function recalledWorkerStart(
  chat: string
): Promise<{ place: string; agent: string | null } | null> {
  return (await read())[chat] ?? null
}

export async function recordWorkerStart(
  chat: string,
  choice: { place: string; agent: string | null }
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(rememberWorkerStart(await read(), chat, choice))
    )
  } catch {
    // Storage blocked: the next New worker opens on the default.
  }
}
