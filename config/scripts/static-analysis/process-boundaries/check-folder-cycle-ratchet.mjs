import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  readChangedSources,
  resolveComparisonBase
} from '../../git/pr-diff-base/changed-sources.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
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
const ALLOWED_PAIRS = new Set([
  // Provider usage packages share the usage scan-worker protocol/entry/spawn boundary like claude-usage and muse-usage.
  'src/main: antigravity-usage <-> usage'
])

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

const CACHE_NAME = 'folder-cycle-base-v1'
const CACHE_DISABLE_VAR = 'ORCA_FOLDER_CYCLE_CACHE'
// One entry per tree, about 300 KB for a base's three.
const CACHE_MAX_ENTRIES = 96

function appendImport(imports, edge, line) {
  const lines = imports.get(edge)
  if (lines) {
    lines.push(line)
  } else {
    imports.set(edge, [line])
  }
}

function adjustEdgeCount(counts, edge, delta) {
  const next = (counts.get(edge) ?? 0) + delta
  if (next > 0) {
    counts.set(edge, next)
  } else {
    counts.delete(edge)
  }
}

function hasCompleteWorkingTrees(root) {
  try {
    const output = execFileSync(
      'git',
      ['ls-files', '-v', '-z', '--', ...TREES.map(({ root: treeRoot }) => treeRoot)],
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
    for (const entry of output.split('\0')) {
      if (entry && !entry.startsWith('H ')) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

function resolveBaseTreeOids(root, base) {
  if (!hasCompleteWorkingTrees(root)) {
    return null
  }
  try {
    const output = execFileSync(
      'git',
      ['rev-parse', ...TREES.map(({ root: treeRoot }) => `${base}:${treeRoot}`)],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
    const oids = output.trim().split(/\r?\n/)
    return oids.length === TREES.length && oids.every((oid) => /^[0-9a-f]{40,}$/.test(oid))
      ? oids
      : null
  } catch {
    return null
  }
}

/** The base's checked sources as path to blob OID, or null when one is a symlink, whose text is outside the tree. */
function listBaseBlobs(root, base) {
  const output = execFileSync(
    'git',
    ['ls-tree', '-r', '-z', base, '--', ...TREES.map(({ root: treeRoot }) => treeRoot)],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  const blobs = new Map()
  for (const entry of output.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t')
    const file = entry.slice(tab + 1)
    if (isCheckedSource(file)) {
      const [mode, , oid] = entry.slice(0, tab).split(' ')
      if (!mode.startsWith('100')) {
        return null
      }
      blobs.set(file, oid)
    }
  }
  return blobs
}

function isBlob(text, oid) {
  const header = `blob ${Buffer.byteLength(text)}\0`
  return hash(oid.length === 40 ? 'sha1' : 'sha256', header + text) === oid
}

function treeCacheKey(treeRoot, treeOid) {
  return hash('sha256', `${treeRoot}\0${treeOid}`)
}

/**
 * When every base tree's cross-folder edge counts are cached, apply only the diff from `base`.
 * Returns `0` when every tree passes, or `null` to fall back to the full scan (cache miss or failure diagnostics).
 */
function tryCachedPass(root, base, treeOids, cache) {
  const cachedTrees = TREES.map((tree, index) => {
    const entries = cache.get(treeCacheKey(tree.root, treeOids[index]))
    if (!entries) {
      return null
    }
    return { tree, baseCounts: new Map(entries), currentCounts: new Map(entries) }
  })
  if (cachedTrees.some((entry) => entry === null)) {
    return null
  }
  const changes = readChangedSources(root, base, isCheckedSource)
  const seenFiles = new Set()
  for (const { file, basePath, source, baseSource } of changes) {
    if ((file && (source === null || seenFiles.has(file))) || (basePath && baseSource === null)) {
      return null
    }
    if (file) {
      seenFiles.add(file)
    }
  }
  for (const { file, basePath, source, baseSource } of changes) {
    if (basePath) {
      const target = cachedTrees.find(({ tree }) => tree.folder.test(basePath))
      for (const { edge } of findFolderImports(basePath, baseSource, target.tree)) {
        adjustEdgeCount(target.currentCounts, edge, -1)
      }
    }
    if (file) {
      const target = cachedTrees.find(({ tree }) => tree.folder.test(file))
      for (const { edge } of findFolderImports(file, source, target.tree)) {
        adjustEdgeCount(target.currentCounts, edge, 1)
      }
    }
  }
  const summaries = cachedTrees.map(({ tree, baseCounts, currentCounts }) => ({
    tree,
    pairs: mutualFolderPairs(currentCounts, tree),
    basePairs: new Set(mutualFolderPairs(baseCounts, tree))
  }))
  if (summaries.some(({ pairs, basePairs }) => pairs.length > basePairs.size)) {
    return null
  }
  for (const { tree, pairs, basePairs } of summaries) {
    console.log(
      `folder-cycle OK — ${pairs.length} pairs of ${tree.root} folders import each other (${basePairs.size} before this change).`
    )
  }
  return 0
}

/**
 * Unchanged files contribute the same import lines to both sides of the comparison.
 * `baseIsExact`: every base file was counted from its text in `baseBlobs`. An edit during the scan makes it false.
 */
function collectFolderImports(root, base, baseBlobs) {
  const trees = TREES.map((tree) => ({ tree, imports: new Map(), baseImports: new Map() }))
  const current = []
  const scanned = new Map()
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
    if (baseBlobs) {
      const oid = baseBlobs.get(file)
      scanned.set(file, oid !== undefined && isBlob(text, oid))
    }
  }
  // Read the diff after the scan so it includes edits made while reading the files.
  const changes = readChangedSources(root, base, isCheckedSource)
  const changed = new Set(changes.map(({ file }) => file))
  for (const { file, baseImports, edge, line } of current) {
    if (!changed.has(file)) {
      appendImport(baseImports, edge, line)
    }
  }
  for (const { basePath, baseSource } of changes) {
    if (basePath && baseSource !== null) {
      record(basePath, baseSource, true)
    }
  }
  const unchanged = [...scanned].filter(([file]) => !changed.has(file))
  const readAtBase = changes.filter(({ basePath, baseSource }) => basePath && baseSource !== null)
  const baseIsExact =
    Boolean(baseBlobs) &&
    unchanged.every(([, matches]) => matches) &&
    unchanged.length + readAtBase.length === baseBlobs.size
  return { trees, baseIsExact }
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
  const base = resolveComparisonBase(root)
  const cacheEnabled = !process.env.CI && process.env[CACHE_DISABLE_VAR] !== '0'
  const treeOids = cacheEnabled ? resolveBaseTreeOids(root, base) : null
  const cache = treeOids
    ? openCloneResultCache(root, {
        name: CACHE_NAME,
        disableVariable: CACHE_DISABLE_VAR,
        signature: () => analysisSignature(import.meta.filename, ['rolldown']),
        maxEntries: CACHE_MAX_ENTRIES
      })
    : null
  if (cache && treeOids) {
    const fast = tryCachedPass(root, base, treeOids, cache)
    if (fast !== null) {
      cache.save()
      return fast
    }
  }
  const { trees, baseIsExact } = collectFolderImports(
    root,
    base,
    cache ? listBaseBlobs(root, base) : null
  )
  // Other worktrees trust these counts for days, so publish only what the base itself holds.
  if (cache && baseIsExact) {
    trees.forEach(({ tree, baseImports }, index) => {
      const key = treeCacheKey(tree.root, treeOids[index])
      if (!cache.get(key)) {
        cache.set(
          key,
          [...baseImports].map(([edge, lines]) => [edge, lines.length])
        )
      }
    })
    cache.save()
  }
  const results = trees.map(checkTree)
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
