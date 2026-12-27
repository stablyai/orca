import { parentPort } from 'node:worker_threads'
import { readModuleExportFacts } from './module-export-facts.mjs'

parentPort.on('message', (files) => {
  parentPort.postMessage(files.map(([file, text]) => [file, readModuleExportFacts(file, text)]))
})
