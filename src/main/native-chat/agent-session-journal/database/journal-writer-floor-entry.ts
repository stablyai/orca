import { parentPort, workerData } from 'node:worker_threads'
import { readJournalRunChatWriterFloor } from './journal-run-chat-writer-floor'

const directory: unknown = parentPort ? workerData : process.argv[2]
const floor = typeof directory === 'string' ? readJournalRunChatWriterFloor(directory) : null
if (parentPort) {
  parentPort.postMessage(floor)
} else {
  process.stdout.write(JSON.stringify({ floor: floor === undefined ? 'absent' : floor }))
}
