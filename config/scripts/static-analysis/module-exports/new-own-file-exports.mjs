import { readFileSync } from 'node:fs'
import path from 'node:path'
import { readChangedSources } from '../../git/pr-diff-base/changed-sources.mjs'
import { readModuleExportFacts } from './module-export-facts.mjs'

const SOURCE = /\.[cm]?[jt]sx?$/

const EXPLAINS_EXPORT = /\bexported\b|\bexport (?:for|so)\b/i

/** The comment right above an export, however many lines it has. */
function commentAbove(text, comments, start) {
  let from = start
  for (const comment of comments.toReversed()) {
    if (comment.end <= from && text.slice(comment.end, from).trim() === '') {
      from = comment.start
    }
  }
  return text.slice(from, start)
}

/**
 * Exports that only their own file reads, if this change added the `export` or removed the last other reader.
 * `ownFile` holds every such export in the tree. Code moved between changed files is not new.
 */
export function findNewOwnFileExports(root, comparisonBase, ownFile, { modules, resolve }) {
  const changes = readChangedSources(root, comparisonBase, (file) => SOURCE.test(file))
  const exportedBefore = new Set()
  const readBefore = new Set()
  const markRead = (file, name) => {
    if (file && !readBefore.has(`${file}\0${name}`)) {
      readBefore.add(`${file}\0${name}`)
      modules.get(file)?.stars.forEach((specifier) => markRead(resolve(file, specifier), name))
    }
  }
  for (const { basePath, baseSource } of changes) {
    if (baseSource === null) {
      continue
    }
    const { exports, uses } = readModuleExportFacts(basePath, baseSource)
    exports.forEach(({ name }) => exportedBefore.add(name))
    for (const [specifier, name] of uses) {
      const target = resolve(basePath, specifier)
      if (target !== basePath) {
        markRead(target, name)
      }
    }
  }
  const changed = new Set(changes.map(({ file }) => file))
  const isAdded = (file, name) => changed.has(file) && !exportedBefore.has(name)
  const isNew = ({ file, name }) => readBefore.has(`${file}\0${name}`) || isAdded(file, name)
  const newByFile = Map.groupBy(ownFile.filter(isNew), ({ file }) => file)
  return [...newByFile].flatMap(([file, entries]) => {
    const source = readFileSync(path.join(root, file), 'utf8')
    const { exports, comments } = readModuleExportFacts(file, source)
    const starts = new Map(exports.map(({ name, start }) => [name, start]))
    // An overloaded function is listed once per signature.
    return [...new Set(entries.map(({ name }) => name))].flatMap((name) => {
      const start = starts.get(name)
      if (EXPLAINS_EXPORT.test(commentAbove(source, comments, start))) {
        return []
      }
      const text = source.slice(start).split(/\r?\n/, 1)[0]
      const line = source.slice(0, start).split('\n').length
      // A lost reader leaves this text as it was, so it cannot look like a revert.
      return [{ file, name, line, restores: isAdded(file, name) ? [{ file, text }] : null }]
    })
  })
}
