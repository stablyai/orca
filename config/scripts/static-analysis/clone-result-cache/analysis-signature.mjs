import { hash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

const LOCAL_IMPORT = /\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g

/** The analysis code: `entry` and every local module it imports. */
export function analysisFiles(entry) {
  const files = new Set([entry])
  for (const file of files) {
    for (const [, specifier] of fs.readFileSync(file, 'utf8').matchAll(LOCAL_IMPORT)) {
      const target = path.resolve(path.dirname(file), specifier)
      // A comment can quote an import of a file that does not exist.
      if (fs.existsSync(target)) {
        files.add(target)
      }
    }
  }
  return [...files]
}

function readAnalysisInput(file) {
  const text = fs.readFileSync(file, 'utf8')
  const { ctimeMs, mtimeMs } = fs.statSync(file)
  // An edit after module load but before the first signature would name old results for new code.
  if (Math.max(ctimeMs, mtimeMs) >= performance.timeOrigin) {
    throw new Error(`Analysis changed during this run: ${file}`)
  }
  return text
}

/** Names a clone cache file: whatever, besides a file's own content, decides its result. */
export function analysisSignature(entry, packages) {
  const { resolve } = createRequire(entry)
  // A package's manifest pins its native binding's exact version.
  const manifests = packages.map((name) => readAnalysisInput(resolve(`${name}/package.json`)))
  const bindingOverrides = Object.entries(process.env)
    .filter(([name]) => name.startsWith('NAPI_RS_'))
    .sort()
  return hash(
    'sha256',
    JSON.stringify([
      process.platform,
      process.arch,
      process.version,
      process.versions.bun ?? null,
      bindingOverrides,
      manifests,
      analysisFiles(entry).map(readAnalysisInput)
    ])
  )
}
