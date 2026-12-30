import { statSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { collectChangedFiles } from './check-changed-pass-cache.mjs'
import { selectUnitTests } from './check-changed-direct-tests.mjs'
import { planForFiles, resolveMergeBase } from './check-changed.mjs'

function sourcePath(root, input) {
  const absolute = path.resolve(root, input)
  const file = path.relative(root, absolute).split(path.sep).join('/')
  if (
    file.startsWith('../') ||
    path.isAbsolute(file) ||
    !statSync(absolute, { throwIfNoEntry: false })?.isFile()
  ) {
    throw new Error(`Expected a file in this repository: ${input}`)
  }
  return file
}

function changedFiles(root, base) {
  const { ref, mergeBase } = resolveMergeBase(root, base)
  if (base !== undefined && ref !== base) {
    throw new Error(`Cannot resolve base ${base}.`)
  }
  return collectChangedFiles(root, mergeBase)
}

function targets(root, inputs, base) {
  if (inputs.length && base !== undefined) {
    throw new Error('Choose either source files or --base=<ref>.')
  }
  const files = inputs.length
    ? inputs.map((input) => sourcePath(root, input))
    : changedFiles(root, base)
  const { unitTests } = planForFiles(root, files)
  // Diff previews already include untracked tests as changed files.
  const { explicit, error } = selectUnitTests(root, unitTests, {
    includeUntracked: inputs.length > 0
  })
  if (error !== null) {
    throw new Error(`Could not list direct tests: ${error}`)
  }
  return explicit
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { base: { type: 'string' }, json: { type: 'boolean' } }
  })
  const files = targets(process.cwd(), positionals, values.base)
  console.log(
    values.json ? JSON.stringify(files) : files.join('\n') || 'No direct unit tests selected.'
  )
} catch (error) {
  console.error(`test:targets: ${error.message ?? error}`)
  process.exitCode = 1
}
