import {
  readChangedSources,
  resolveComparisonBase
} from '../../git/pr-diff-base/changed-sources.mjs'
import { dropReverts } from '../../git/pr-diff-base/revert-history.mjs'
import { isGrowthEnforced } from '../../preflight/changed-checks/growth-rule-scope.mjs'
import { readModuleExportFacts } from './module-export-facts.mjs'

/** Pull requests opened from here on fail; older ones and local runs only get the warning. */
const ENFORCED_FROM = '2026-12-31T00:00:00Z'
const SOURCE = /\.[cm]?[jt]sx?$/
// A platform variant must offer what its sibling does.
const REPORTED = /(?<!\.(?:web|native|ios|android))\.[cm]?tsx?$/
// Each finding costs a search of the file's history; a revert of a large clean-up has thousands.
const MAX_FINDINGS = 50
// The character after the name is part of the match, so a longer name never looks the same.
const DECLARATION =
  /^export (?:declare |abstract |async )*(?:function|const|class|type|interface|enum) ([A-Za-z_$][\w$]*)(?:[^\w$]|$)/
const COMMENT_LINE = /^\s*(?:\/\/|\/?\*)/
const EXPLAINS_EXPORT = /\bexported\b|\bexport (?:for|so)\b/i

function isExplained(lines, index) {
  const above = lines.slice(0, index)
  const start = above.findLastIndex((line) => !COMMENT_LINE.test(line)) + 1
  return EXPLAINS_EXPORT.test(above.slice(start).join('\n'))
}

const passesOnExports = ({ exports, stars }) =>
  stars.length > 0 || exports.some(({ local }) => local === null)

/** New `export` declarations in changed files, for names in `ownFile`: those that only their own file reads. */
function findNewOwnFileExports(changes, ownFile) {
  const before = new Map(
    changes
      .filter(({ baseSource }) => baseSource !== null)
      .map(({ basePath, baseSource }) => [basePath, readModuleExportFacts(basePath, baseSource)])
  )
  // Whichever changed file had the name: code may move between them.
  const exportedBefore = new Set(
    [...before.values()].flatMap(({ exports }) => exports.map(({ name }) => name))
  )
  const own = new Set(ownFile.map(({ file, name }) => `${file}\0${name}`))
  return changes.flatMap(({ file, source, basePath }) => {
    if (source === null || !REPORTED.test(file)) {
      return []
    }
    const base = before.get(basePath)
    const now = readModuleExportFacts(file, source)
    const names = new Set(now.exports.map(({ name }) => name))
    // An export that is gone may live on under a new name.
    const mayHaveRenamed = base?.exports.some(({ name }) => !names.has(name))
    if (mayHaveRenamed || passesOnExports(now) || (base && passesOnExports(base))) {
      return []
    }
    const lines = source.split(/\r?\n/)
    const seen = new Set()
    return lines.flatMap((text, index) => {
      const [declaration, name] = DECLARATION.exec(text) ?? []
      // An overloaded function repeats its name; the first signature carries the comment.
      if (!name || seen.has(name) || exportedBefore.has(name) || !own.has(`${file}\0${name}`)) {
        return []
      }
      seen.add(name)
      const restores = [{ file, text: declaration }]
      return isExplained(lines, index) ? [] : [{ file, name, line: index + 1, restores }]
    })
  })
}

/** Reports them and returns 1 when that fails the run. Trouble with git or a file never does. */
export function checkNewOwnFileExports(root, ownFile) {
  try {
    const base = resolveComparisonBase(root)
    const enforced = isGrowthEnforced(ENFORCED_FROM)
    const changes = readChangedSources(root, base, (file) => SOURCE.test(file))
    const unreadable = changes.find(({ basePath, baseSource }) => basePath && baseSource === null)
    if (unreadable) {
      throw new Error(`git cannot read ${unreadable.basePath} at the base`)
    }
    const found = findNewOwnFileExports(changes, ownFile).slice(0, MAX_FINDINGS)
    const added = dropReverts(root, base, found, { mayFetch: enforced })
    for (const { file, name, line, isRevert } of added) {
      const level = enforced && isRevert === false ? 'error' : 'warning'
      const message = `${file}:${line} ${name} is only used here: drop \`export\`, or say above it why it is exported ("Exported for …").`
      console.error(`::${level} file=${file},line=${line}::${message}`)
      if (level === 'warning') {
        console.error(`warning: ${message}`)
      }
    }
    return enforced && added.some(({ isRevert }) => isRevert === false) ? 1 : 0
  } catch (error) {
    console.error(`warning: new own-file exports not checked: ${String(error).split('\n')[0]}`)
    return 0
  }
}
