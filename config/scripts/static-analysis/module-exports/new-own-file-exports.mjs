import { readModuleExportFacts } from './module-export-facts.mjs'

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

/** The export statement up to its name and the character after it, which no longer name shares. */
function textThroughName(source, start, name) {
  const word = new RegExp(String.raw`(?<![\w$])${name.replace(/\$/g, '\\$&')}(?![\w$])`, 'g')
  word.lastIndex = start
  return source.slice(start, (word.exec(source)?.index ?? start) + name.length + 1)
}

/**
 * Exports in `ownFile`, the ones that only their own file reads, that no changed file had at the base.
 * So code may move between changed files. `changes` holds each changed file's text now and at the base.
 */
export function findNewOwnFileExports(changes, ownFile) {
  const exportedBefore = new Set()
  for (const { basePath, baseSource } of changes) {
    if (baseSource !== null) {
      readModuleExportFacts(basePath, baseSource).exports.forEach(({ name }) =>
        exportedBefore.add(name)
      )
    }
  }
  return changes.flatMap(({ file, source, basePath, baseSource }) => {
    const names = new Set(
      ownFile
        .filter((entry) => entry.file === file && !exportedBefore.has(entry.name))
        .map(({ name }) => name)
    )
    // A base file that git could not read would make every export look new.
    if (names.size === 0 || source === null || (basePath && baseSource === null)) {
      return []
    }
    const { exports, comments } = readModuleExportFacts(file, source)
    return [...names].flatMap((name) => {
      const { start } = exports.find((entry) => entry.name === name)
      if (EXPLAINS_EXPORT.test(commentAbove(source, comments, start))) {
        return []
      }
      const line = source.slice(0, start).split('\n').length
      return [
        { file, name, line, restores: [{ file, text: textThroughName(source, start, name) }] }
      ]
    })
  })
}
