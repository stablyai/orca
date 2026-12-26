import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { readModuleExportFacts } from './module-export-facts.mjs'

const { root } = workerData

parentPort.on('message', (files) => {
  parentPort.postMessage(
    files.map((file) => [
      file,
      readModuleExportFacts(file, readFileSync(path.join(root, file), 'utf8'))
    ])
  )
})
