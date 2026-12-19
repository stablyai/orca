import {
  readWorkerStartMemory,
  rememberWorkerStart,
  type WorkerStartMemory
} from '../../../../../../../shared/orchestration/fleet-dashboard/worker-start-choices'

// Where each chat last started a worker, so its next New worker opens on the same host and agent.
const STORAGE_KEY = 'orca.nativeChat.workerStartChoice'

function read(): WorkerStartMemory {
  try {
    return readWorkerStartMemory(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'))
  } catch {
    return {}
  }
}

export function recalledWorkerStart(chat: string): { place: string; agent: string | null } | null {
  return read()[chat] ?? null
}

export function recordWorkerStart(chat: string, choice: { place: string; agent: string | null }) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rememberWorkerStart(read(), chat, choice)))
  } catch {
    // Storage full or blocked: the next New worker opens on the default.
  }
}
