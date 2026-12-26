import { parentPort } from 'node:worker_threads'
import { readModuleExportFacts } from './module-export-facts.mjs'

parentPort.on('message', (sources) => {
  parentPort.postMessage(sources.map(([file, text]) => [file, readModuleExportFacts(file, text)]))
})
