import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { runEntryRatchet } from '../../ratchet-baseline/ratchet-baseline.mjs'
import {
  collectStringLeaves,
  repairTranslatedValue
} from '../../../locale-catalog/locale-translation-policy.mjs'
import { findZhResidue } from '../../../locale-catalog/locale-zh-mechanical-residue.mjs'

// Why a ratchet: zh.json already carries policy drift and translation residue that predate this
// gate; grandfather them so the list may only shrink, and fail only what a new PR introduces.
const BASELINE_PATH = 'config/zh-catalog-quality-baseline.txt'
const LOCALES_DIR = path.join('src', 'renderer', 'src', 'i18n', 'locales')

function readCatalogs(root) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, LOCALES_DIR, name), 'utf8'))
  return { en: read('en.json'), zh: read('zh.json') }
}

// The runner explains one entry at a time; read the catalogs once per process.
let catalogsCache = null
function cachedCatalogs(root) {
  catalogsCache ??= readCatalogs(root)
  return catalogsCache
}

function lookup(catalog, key) {
  return key.split('.').reduce((cursor, part) => cursor?.[part], catalog)
}

function policyWouldWrite(key, enValue, zhValue) {
  return repairTranslatedValue({ key, enValue, localeValue: zhValue, locale: 'zh' })
}

/** `<kind>:<key>` for every zh value the repair policy would rewrite or that carries residue. */
export function collectZhCatalogQualityEntries(root = process.cwd()) {
  const { en, zh } = readCatalogs(root)
  const entries = new Set()

  for (const leaf of collectStringLeaves(en)) {
    const value = lookup(zh, leaf.key)
    if (typeof value !== 'string') {
      continue
    }
    if (policyWouldWrite(leaf.key, leaf.value, value) !== value) {
      entries.add(`policy-drift:${leaf.key}`)
    }
    if (findZhResidue(value).length > 0) {
      entries.add(`residue:${leaf.key}`)
    }
  }
  return [...entries].sort()
}

/** Why a `kind:key` entry exists: the value the policy would write, or the residue it carries. */
export function explainZhCatalogQualityEntry({ en, zh }, entry) {
  const [kind, key] = entry.split(/:(.+)/)
  const enValue = lookup(en, key)
  const zhValue = lookup(zh, key)
  if (kind === 'policy-drift') {
    return `policy would write ${JSON.stringify(
      policyWouldWrite(key, enValue, zhValue)
    )} (en: ${JSON.stringify(enValue)})`
  }
  return `${findZhResidue(zhValue)
    .map((hit) => `${hit.rule} "${hit.evidence}"`)
    .join('; ')} (en: ${JSON.stringify(enValue)})`
}

const RATCHET = {
  name: 'zh-catalog-quality',
  baselinePath: BASELINE_PATH,
  header: [
    '# zh.json values the repair policy would rewrite, or that carry machine-translation residue.',
    '# Each line is `<kind>:<key>` with kind in policy-drift | residue.',
    '# RATCHET: the list may only SHRINK. Fix the value, or the policy when the policy is wrong.',
    '# Regenerate/prune: pnpm check:zh-catalog-quality-ratchet --prune   (removes stale entries only)'
  ],
  collect: collectZhCatalogQualityEntries,
  explain: (entry, root) => explainZhCatalogQualityEntry(cachedCatalogs(root), entry),
  fix: [
    'This zh.json value contradicts the locale policy or carries translation residue.',
    'Policy drift: the line under each entry shows what the policy would write. If that is the better zh, edit the value to it.',
    'If the current value is the correct one, the rule is wrong: narrow it, or add a key override in',
    'config/scripts/locale-catalog/locale-key-overrides.mjs. Do not clear this with',
    'repair-locale-catalog.mjs --locale zh: it rewrites every drifted value in the catalog, wrong rules included.',
    'Residue: edit the string (full-width punctuation, curly quotes, 你, mainland terms).'
  ]
}

export function main(root = process.cwd(), arg = undefined) {
  return runEntryRatchet(RATCHET, root, arg)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
