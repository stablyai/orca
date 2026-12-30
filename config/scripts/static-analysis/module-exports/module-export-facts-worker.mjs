import { parentPort } from 'node:worker_threads'
import { packedModuleExportFacts } from './module-export-facts.mjs'

parentPort.on('message', (files) => {
  parentPort.postMessage(files.map(([file, text]) => [file, packedModuleExportFacts(file, text)]))
})
