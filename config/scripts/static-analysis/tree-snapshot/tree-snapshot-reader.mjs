import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { MAX_FILE_BYTES, readSourceFile } from './tree-snapshot-source.mjs'

parentPort.on('message', ({ first, end, files, buffer }) => {
  const bytes = Buffer.from(buffer)
  const sizes = []
  let used = 0
  for (const file of files) {
    // Leave space for one extra byte to detect a file that grew after stat.
    if (used + MAX_FILE_BYTES >= bytes.length) {
      break
    }
    const source = readSourceFile(path.join(workerData.root, file), bytes, used)
    sizes.push(source?.length ?? -1)
    used += source?.length ?? 0
  }
  parentPort.postMessage({ first, end, sizes, used, buffer }, [buffer])
})
