import { parentPort } from 'node:worker_threads'
import { readModuleExportFacts } from './module-export-facts.mjs'

// The whole cache is read at once and dropped past a size limit, so names are stored once per specifier.
function packFacts({ exports, uses, stars, comments }) {
  const names = new Map()
  for (const [specifier, name] of uses) {
    names.set(specifier, (names.get(specifier) ?? new Set()).add(name))
  }
  return [
    exports.map(({ name, local, start }) =>
      local === name ? [name, start] : [name, start, local]
    ),
    [...names].map(([specifier, used]) => [specifier, ...used]),
    stars,
    comments.map(({ start, end }) => [start, end])
  ]
}

parentPort.on('message', (files) => {
  parentPort.postMessage(
    files.map(([file, text]) => [file, packFacts(readModuleExportFacts(file, text))])
  )
})
