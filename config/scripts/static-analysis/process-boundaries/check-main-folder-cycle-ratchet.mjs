import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  readChangedSources,
  resolveComparisonBase
} from '../../git/pr-diff-base/changed-sources.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import {
  isProductTypeScriptPath,
  readTrackedSources
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { isTestOnlySourcePath } from './test-only-source-path.mjs'

// Two src/main folders that import each other cannot be read, tested or moved apart.
// Type-only imports count too: a type in the wrong folder ties the two just the same.
// Counted against the change's base, not a list: two unrelated changes can form a pair, which would break a list on main.

const FOLDER = /^src\/main\/([^/]+)\/./
// A regex, because parsing all of src/main takes ten times as long and finds the same imports.
const IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"])([^'"\n]+)\1/g
const SHOWN_IMPORTS = 3
/** Approved exceptions as 'bots <-> git', names in alphabetical order, each with a comment that says why. */
const ALLOWED_PAIRS = new Set([])

function isCheckedSource(file) {
  return FOLDER.test(file) && isProductTypeScriptPath(file) && !isTestOnlySourcePath(file)
}

/** The same sources as they were at the change's base. */
function sourcesAtBase(root, sources) {
  const base = new Map(sources)
  const changes = readChangedSources(root, resolveComparisonBase(root), isCheckedSource)
  for (const { file } of changes) {
    base.delete(file)
  }
  for (const { basePath, baseSource } of changes) {
    if (basePath) {
      base.set(basePath, baseSource)
    }
  }
  return base
}

/** `{ 'bots -> git': ['src/main/bots/x.ts imports ../git/y', ...] }` for each folder that imports another. */
function collectFolderImports(sources) {
  const imports = new Map()
  for (const [file, text] of sources) {
    const from = FOLDER.exec(file)[1]
    for (const [, , specifier] of text.matchAll(IMPORT)) {
      const to = FOLDER.exec(`${sourceImportPath(file, specifier) ?? ''}/index`)?.[1]
      if (to && to !== from) {
        const edge = `${from} -> ${to}`
        imports.set(edge, [...(imports.get(edge) ?? []), `${file} imports ${specifier}`])
      }
    }
  }
  return imports
}

function mutualFolderPairs(imports) {
  return [...imports.keys()]
    .map((edge) => edge.split(' -> '))
    .filter(([from, to]) => from < to && imports.has(`${to} -> ${from}`))
    .map((pair) => pair.join(' <-> '))
    .filter((pair) => !ALLOWED_PAIRS.has(pair))
    .sort()
}

/** The imports in each direction, those this change added first. */
function describePair(pair, imports, baseImports) {
  const [a, b] = pair.split(' <-> ')
  return [`${a} -> ${b}`, `${b} -> ${a}`].flatMap((edge) => {
    const earlier = new Set(baseImports.get(edge))
    const [old, added] = [true, false].map((wasThere) =>
      imports.get(edge).filter((line) => earlier.has(line) === wasThere)
    )
    const lines = [...added.map((line) => `${line} (new)`), ...old]
    const hidden = lines.length - SHOWN_IMPORTS
    return [
      `  ${edge} (${lines.length})`,
      ...lines.slice(0, SHOWN_IMPORTS).map((line) => `    ${line}`),
      ...(hidden > 0 ? [`    and ${hidden} more`] : [])
    ]
  })
}

export function main(root = process.cwd()) {
  const sources = readTrackedSources(root, ['src/main'], isCheckedSource)
  const imports = collectFolderImports(sources)
  const baseImports = collectFolderImports(sourcesAtBase(root, sources))
  const pairs = mutualFolderPairs(imports)
  const basePairs = new Set(mutualFolderPairs(baseImports))
  if (pairs.length <= basePairs.size) {
    console.log(
      `main-folder-cycle OK — ${pairs.length} pairs of src/main folders import each other (${basePairs.size} before this change).`
    )
    return 0
  }
  for (const pair of pairs.filter((name) => !basePairs.has(name))) {
    console.error(`::error::These src/main folders now import each other: ${pair}`)
    console.error(describePair(pair, imports, baseImports).join('\n'))
  }
  console.error(`
This change raises the number of such pairs from ${basePairs.size} to ${pairs.length}. For each, drop the new direction:
- a type or helper that only the other folder needs: move its declaration there;
- one that both need: move it to the lower-level folder, or to src/shared if other processes use it;
- a call back up: pass in a function or a narrow interface instead of importing it.
If a pair must exist (a revert, say), add it to ALLOWED_PAIRS in check-main-folder-cycle-ratchet.mjs with the reason.`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
