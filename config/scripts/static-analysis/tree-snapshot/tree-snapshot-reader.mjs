import fs from 'node:fs'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'

const BATCH_FILES = 64

const { root, files, nextFile, maxFileBytes } = workerData
const batches = []
let first
while ((first = Atomics.add(nextFile, 0, BATCH_FILES)) < files.length) {
  const chunks = []
  // -1 marks a file left out, which readers then open themselves.
  const sizes = files.slice(first, first + BATCH_FILES).map((file) => {
    try {
      const bytes = fs.readFileSync(path.join(root, file))
      if (bytes.length <= maxFileBytes) {
        chunks.push(bytes)
        return bytes.length
      }
    } catch {
      // Deleted in the working tree, or a link that leads nowhere.
    }
    return -1
  })
  batches.push({ first, sizes, bytes: new Uint8Array(Buffer.concat(chunks)) })
}
parentPort.postMessage(
  batches,
  batches.map(({ bytes }) => bytes.buffer)
)
