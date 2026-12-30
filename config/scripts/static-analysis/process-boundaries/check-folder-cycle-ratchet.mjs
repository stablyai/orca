import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  readChangedSources,
  resolveComparisonBase
} from '../../git/pr-diff-base/changed-sources.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import {
  isProductTypeScriptPath,
  trackedSourceEntries
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { commentSpans } from '../ratchet-baseline/strip-comments.mjs'
import { isTestOnlySourcePath } from './test-only-source-path.mjs'

// Two folders that import each other cannot be read, tested or moved apart.
// Type-only imports count too: a type in the wrong folder ties the two just the same.
// Counted against the change's base, not a list: two unrelated changes can form a pair, which would break a list on main.

/** `folder` captures a file's folder. In the renderer that is a subject in a layer, such as lib/editor. */
const TREES = [
  { root: 'src/main', folder: /^src\/main\/([^/]+)\/./ },
  { root: 'src/shared', folder: /^src\/shared\/([^/]+)\/./ },
  { root: 'src/renderer/src', folder: /^src\/renderer\/src\/([^/]+\/[^/]+)\/./ }
]
// A regex, because parsing all of these files takes ten times as long and finds the same imports.
const IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"])([^'"\n]+)\1/g
const SHOWN_IMPORTS = 3
/** Approved exceptions as 'src/main: bots <-> git', names in alphabetical order, each with a comment that says why. */
// WeCom's installer registers the lazy host in connector-cloud, while its bridge, credential store
// and installer use that folder's shared reply-outbox and lifecycle helpers: the same two-way shape
// as the Feishu/Lark and Telegram local connectors, whose pairs already exist at the PR's base.
const ALLOWED_PAIRS = new Set(['src/main: connector-cloud <-> wecom'])

function isCheckedSource(file) {
  return (
    TREES.some(({ folder }) => folder.test(file)) &&
    isProductTypeScriptPath(file) &&
    !isTestOnlySourcePath(file)
  )
}

/** Never false inside a comment, but may be true outside one: a glob or URL in a string looks the same. */
function mayBeInComment(text, index) {
  const lineStart = text.lastIndexOf('\n', index) + 1
  const blockStart = text.lastIndexOf('/*', index)
  return (
    text.slice(lineStart, index).includes('//') ||
    (blockStart !== -1 && !text.slice(blockStart + 2, index).includes('*/'))
  )
}

/** What a file imports from other folders of its tree, as `{ edge, specifier, index }`. */
function findFolderImports(file, text, { folder }) {
  const from = folder.exec(file)?.[1]
  if (!from) {
    return []
  }
  const imports = [...text.matchAll(IMPORT)].flatMap(({ index, 2: specifier }) => {
    const to = folder.exec(`${sourceImportPath(file, specifier) ?? ''}/index`)?.[1]
    return to && to !== from ? [{ edge: `${from} -> ${to}`, specifier, index }] : []
  })
  // Only a parse tells for sure, and parsing every file would make this check several times slower.
  if (!imports.some(({ index }) => mayBeInComment(text, index))) {
    return imports
  }
  const comments = commentSpans(text, file)
  return imports.filter(
    ({ index }) => !comments.some(({ start, end }) => start <= index && index < end)
  )
}

function appendImport(imports, edge, line) {
  const lines = imports.get(edge)
  if (lines) {
    lines.push(line)
  } else {
    imports.set(edge, [line])
  }
}

/** Unchanged files contribute the same import lines to both sides of the comparison. */
function collectFolderImports(root) {
  const trees = TREES.map((tree) => ({ tree, imports: new Map(), baseImports: new Map() }))
  const current = []
  const record = (file, text, atBase) => {
    const { tree, imports, baseImports } = trees.find(({ tree }) => tree.folder.test(file))
    for (const { edge, specifier } of findFolderImports(file, text, tree)) {
      // Joining copies the regex capture so it cannot keep the entire source alive.
      const line = [file, ' imports ', specifier].join('')
      if (atBase) {
        appendImport(baseImports, edge, line)
      } else {
        appendImport(imports, edge, line)
        current.push({ file, baseImports, edge, line })
      }
    }
  }
  const roots = TREES.map(({ root }) => root)
  for (const [file, text] of trackedSourceEntries(root, roots, isCheckedSource)) {
    record(file, text, false)
  }
  // Read the diff after the scan so it includes edits made while reading the files.
  const changes = readChangedSources(root, resolveComparisonBase(root), isCheckedSource)
  const changed = new Set(changes.map(({ file }) => file))
  for (const { file, baseImports, edge, line } of current) {
    if (!changed.has(file)) {
      appendImport(baseImports, edge, line)
    }
  }
  for (const { basePath, baseSource } of changes) {
    if (basePath) {
      record(basePath, baseSource, true)
    }
  }
  return trees
}

function mutualFolderPairs(imports, { root }) {
  return [...imports.keys()]
    .map((edge) => edge.split(' -> '))
    .filter(([from, to]) => from < to && imports.has(`${to} -> ${from}`))
    .map((pair) => pair.join(' <-> '))
    .filter((pair) => !ALLOWED_PAIRS.has(`${root}: ${pair}`))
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

/** Prints the outcome for one tree; false when this change raised its number of pairs. */
function checkTree({ tree, imports, baseImports }) {
  const pairs = mutualFolderPairs(imports, tree)
  const basePairs = new Set(mutualFolderPairs(baseImports, tree))
  if (pairs.length <= basePairs.size) {
    console.log(
      `folder-cycle OK — ${pairs.length} pairs of ${tree.root} folders import each other (${basePairs.size} before this change).`
    )
    return true
  }
  for (const pair of pairs.filter((name) => !basePairs.has(name))) {
    console.error(`::error::These ${tree.root} folders now import each other: ${pair}`)
    console.error(describePair(pair, imports, baseImports).join('\n'))
  }
  console.error(
    `\nThis change raises the number of such pairs in ${tree.root} from ${basePairs.size} to ${pairs.length}.`
  )
  return false
}

export function main(root = process.cwd()) {
  const results = collectFolderImports(root).map(checkTree)
  if (results.every(Boolean)) {
    return 0
  }
  console.error(`For each pair, drop the new direction:
- a type or helper that only the other folder needs: move its declaration there;
- one that both need: move it to the lower-level folder, or to src/shared if other processes use it;
- a call back up: pass in a function or a narrow interface instead of importing it.
If a pair must exist (a revert, say), add it to ALLOWED_PAIRS in check-folder-cycle-ratchet.mjs with the reason.`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
