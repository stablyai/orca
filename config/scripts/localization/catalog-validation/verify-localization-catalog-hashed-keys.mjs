import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { readBaseSources, resolveComparisonBase } from '../../git/pr-diff-base/changed-sources.mjs'
import { dropReverts } from '../../git/pr-diff-base/revert-history.mjs'
import { isGrowthEnforced } from '../../preflight/changed-checks/growth-rule-scope.mjs'
import { findFilesNaming } from '../source-extraction/changed-translation-files.mjs'
import { LOCALIZATION_SURFACES } from './localization-surfaces.mjs'

/** Older pull requests are only warned. */
const ENFORCED_FROM = '2026-12-31T00:00:00Z'
// Hex that switches between digits and letters twice, so words and numbers like `decade2020` never match.
const HASH_RE = /^(?=.*(?:\d[a-f]+\d|[a-f]\d+[a-f]))[0-9a-f]{10,12}(?=$|_)/

/** Keys named by a hash, without a plural suffix. */
function collectHashedKeys(catalog, prefix = '', keys = new Set()) {
  for (const [name, child] of Object.entries(catalog)) {
    const hash = HASH_RE.exec(name)?.[0]
    if (hash) {
      keys.add(prefix + hash)
    }
    if (child && typeof child === 'object') {
      collectHashedKeys(child, `${prefix}${name}.`, keys)
    }
  }
  return keys
}

const catalogPath = ({ localesDir }) => `${localesDir.split(path.sep).join('/')}/en.json`
const hashOf = (key) => key.slice(key.lastIndexOf('.') + 1)
const countByHash = (keys) => {
  const counts = new Map()
  for (const key of keys) {
    counts.set(hashOf(key), (counts.get(hashOf(key)) ?? 0) + 1)
  }
  return counts
}

/** This surface's hashed keys that are new to both English catalogs. */
function findNewHashedKeys(root, surface, comparisonBase) {
  const paths = Object.values(LOCALIZATION_SURFACES).map(catalogPath)
  const bases = readBaseSources(root, comparisonBase, paths)
  if (bases.length < paths.length) {
    throw new Error(`the English catalogs at ${comparisonBase.slice(0, 12)} are unreadable`)
  }
  const keysIn = (source) => [...collectHashedKeys(JSON.parse(source))]
  const readKeys = (file) => keysIn(readFileSync(path.join(root, file), 'utf8'))
  const known = bases.flatMap(({ source }) => keysIn(source))
  const knownKeys = new Set(known)
  // A moved key passes: its hash is not used more often than before.
  const before = countByHash(known)
  const now = countByHash(paths.flatMap(readKeys))
  return readKeys(catalogPath(surface)).filter(
    (key) => !knownKeys.has(key) && now.get(hashOf(key)) > (before.get(hashOf(key)) ?? 0)
  )
}

/** Drops keys that some file with the same name used before; `isRevert` on the rest is null when unknown. */
function dropRevertedKeys(root, comparisonBase, keys, mayFetch) {
  const sources = findFilesNaming(root, keys, ['src', 'mobile', ':!*.json']).map((file) => ({
    file,
    text: readFileSync(path.join(root, file), 'utf8')
  }))
  // The catalog's own history is too large to search. Any folder: the file may have moved since.
  const findings = keys.flatMap((key) =>
    sources
      .filter(({ text }) => text.includes(key))
      .map(({ file }) => ({
        key,
        file,
        restores: [{ file: `:(glob)**/${path.posix.basename(file)}`, text: key }]
      }))
  )
  const kept = dropReverts(root, comparisonBase, findings, { mayFetch })
  return keys.flatMap((key) => {
    const uses = findings.filter((finding) => finding.key === key)
    const unproven = kept.filter((finding) => finding.key === key)
    if (unproven.length < uses.length) {
      return []
    }
    const isNew = uses.length > 0 && unproven.every(({ isRevert }) => isRevert === false)
    return { key, file: uses[0]?.file, isRevert: isNew ? false : null }
  })
}

/** Reports keys this change names by a hash instead of words; 1 when that fails the pull request. */
export function reportNewHashedKeys(root, surface) {
  const enforced = isGrowthEnforced(ENFORCED_FROM)
  let kept
  try {
    const comparisonBase = resolveComparisonBase(root)
    const added = findNewHashedKeys(root, surface, comparisonBase)
    kept = dropRevertedKeys(root, comparisonBase, added, enforced)
  } catch (error) {
    console.warn(`warning: New localization keys were not checked for hashes: ${error.message}`)
    return 0
  }
  if (kept.length === 0) {
    return 0
  }
  const fails = enforced && kept.some(({ isRevert }) => isRevert === false)
  const outcome = enforced
    ? 'Only a warning: it is unclear whether this restores an earlier key.'
    : `This does not fail the run. In CI it fails pull requests opened from ${ENFORCED_FROM} on.`
  const message = [
    'New localization keys must say what the text is for, not be a hash:',
    ...kept.map(({ key, file }) => `- ${key}${file ? ` (${file})` : ''}`),
    `Name the place and the purpose, like \`settings.browser.clearCookiesConfirm\`, even if the keys around it are hashed. Rename it in the source and in every catalog, then run \`${surface.syncCatalogCommand}\`. Existing hashed keys stay as they are. See config/i18n-translation-source.md.`,
    ...(fails ? [] : [outcome])
  ].join('\n')
  const level = fails ? 'error' : 'warning'
  console.error(`${level}: ${message}`)
  if (process.env.GITHUB_ACTIONS) {
    // Otherwise a warning is only seen by opening the log of a green job.
    const text = message.replaceAll('%', '%25').replaceAll('\n', '%0A')
    console.error(`::${level} file=${catalogPath(surface)},title=hashed-text-key::${text}`)
  }
  return fails ? 1 : 0
}
