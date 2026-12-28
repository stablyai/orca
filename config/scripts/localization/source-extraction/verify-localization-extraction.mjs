import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { findFilesNaming, readTranslationChange } from './changed-translation-files.mjs'
import { collectSourceFiles } from '../catalog-validation/verify-localization-catalog.mjs'
import { collectSearchKeywordReferences } from '../catalog-validation/verify-localization-catalog-search-keywords.mjs'

const EN_CATALOG_PATH = path.join('src', 'renderer', 'src', 'i18n', 'locales', 'en.json')
// Local runs parse only what the branch can have changed. A key built from another file's constant can be missed,
// so CI reads everything.
const CHANGED_ONLY_FLAG = '--changed-only'
const TRANSLATION_CALL_RE =
  /(?<![\w$'’])t\s*!?\s*(?:\?\.\s*)?[(<`]|\btranslate(?:Main)?\s*!?\s*(?:\?\.\s*)?[(<`]|\bTrans\b|useTranslation|getFixedT|i18nKey/
const EXTRACTED_SOURCE_RE = /\.(?:jsx?|tsx?|mts|cts)$/
const PLACEHOLDER_RE = /\{\{[^}]+\}\}/g
// Extraction misses keys held in data structures or passed as variables, so any literal naming a key keeps it.
// Scoped to src/ so only changes that trigger this check can change its verdict.
const KEY_LITERAL_SCAN_ROOT = 'src'
const KEY_LITERAL_RE = /['"`]([A-Za-z][\w-]*(?:\.[\w-]+)+)['"`]/g
const DYNAMIC_KEY_HEAD_RE =
  /\b(?:t|translate\w*)\(\s*(?:`([A-Za-z][\w-]*\.[\w.-]*)\$\{|['"]([A-Za-z][\w-]*\.[\w.-]*)['"]\s*\+)/g
// i18next resolves `key_one` etc. from the base key at runtime.
const PLURAL_SUFFIX_RE = /_(?:zero|one|two|few|many|other)$/

function flattenCatalog(value, prefix = '', entries = new Map()) {
  if (typeof value === 'string') {
    entries.set(prefix, value)
    return entries
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return entries
  }
  for (const [key, child] of Object.entries(value)) {
    flattenCatalog(child, prefix ? `${prefix}.${key}` : key, entries)
  }
  return entries
}

function placeholders(value) {
  return [...(value.match(PLACEHOLDER_RE) ?? [])].sort().join('|')
}

// Plural extraction splits every count-bearing key; one that only fills {{count}} stays singular in en.json.
function collapseCountOnlyKeys(extracted, english) {
  for (const [key, value] of extracted) {
    // Plural extraction fills a non-literal default with the dotted base key; treat it as dynamic like other calls.
    const base = key.replace(PLURAL_SUFFIX_RE, '')
    if (base !== key && base.includes('.') && value === base) {
      extracted.set(key, '')
    }
  }
  for (const [key, value] of extracted) {
    const base = key.endsWith('_other') ? key.slice(0, -'_other'.length) : null
    // A suffixed key with count (x_one_other) is a pre-native plural call; keep it reported.
    if (
      base &&
      !PLURAL_SUFFIX_RE.test(base) &&
      !english.has(key) &&
      english.has(base) &&
      extracted.get(`${base}_one`) === value
    ) {
      extracted.delete(key)
      extracted.delete(`${base}_one`)
      extracted.set(base, value)
    }
  }
  return extracted
}

export function compareExtraction(extractedCatalog, englishCatalog, searchKeywords = []) {
  const english = flattenCatalog(englishCatalog)
  const extracted = collapseCountOnlyKeys(flattenCatalog(extractedCatalog), english)
  for (const { key, fallback } of searchKeywords) {
    if (typeof fallback === 'string') {
      const existing = extracted.get(key)
      if (existing === undefined || existing === '' || existing === english.get(key)) {
        extracted.set(key, fallback)
      }
    } else if (!extracted.has(key)) {
      extracted.set(key, '')
    }
  }
  const dynamicDefaults = [...extracted.entries()]
    .filter(([, value]) => value.length === 0)
    .map(([key]) => key)
  const missingFromEnglish = [...extracted.keys()].filter((key) => !english.has(key))
  const orphans = [...english.keys()].filter((key) => !extracted.has(key))
  const fallbackDrift = []
  const placeholderMismatches = []

  for (const [key, extractedValue] of extracted) {
    const englishValue = english.get(key)
    if (
      extractedValue.length === 0 ||
      englishValue === undefined ||
      englishValue === extractedValue
    ) {
      continue
    }
    fallbackDrift.push(key)
    if (placeholders(extractedValue) !== placeholders(englishValue)) {
      placeholderMismatches.push(key)
    }
  }

  return {
    extracted,
    english,
    dynamicDefaults,
    missingFromEnglish,
    orphans,
    fallbackDrift,
    placeholderMismatches
  }
}

export function collectKeyLiterals(sourceText, evidence) {
  for (const match of sourceText.matchAll(KEY_LITERAL_RE)) {
    evidence.literals.add(match[1])
  }
  for (const match of sourceText.matchAll(DYNAMIC_KEY_HEAD_RE)) {
    evidence.dynamicPrefixes.add(match[1] ?? match[2])
  }
  return evidence
}

const SOURCE_READ_CONCURRENCY = 64

async function collectSourceKeyEvidence(root) {
  const evidence = {
    literals: new Set(),
    dynamicPrefixes: new Set(),
    searchKeywords: [],
    translationCallFiles: []
  }
  const files = await collectSourceFiles(root, path.join(root, KEY_LITERAL_SCAN_ROOT))
  let index = 0
  await Promise.all(
    Array.from({ length: Math.min(SOURCE_READ_CONCURRENCY, files.length) }, async () => {
      while (index < files.length) {
        const file = files[index++]
        const sourceText = await fs.readFile(file, 'utf8')
        collectKeyLiterals(sourceText, evidence)
        if (EXTRACTED_SOURCE_RE.test(file) && TRANSLATION_CALL_RE.test(sourceText)) {
          evidence.translationCallFiles.push(path.relative(root, file).split(path.sep).join('/'))
        }
        evidence.searchKeywords.push(...collectSearchKeywordReferences(file, sourceText, root))
      }
    })
  )
  return evidence
}

export function findUnreferencedKeys(orphans, extracted, { literals, dynamicPrefixes }) {
  const isNamed = (key) =>
    extracted.has(key) ||
    literals.has(key) ||
    [...dynamicPrefixes].some((prefix) => key.startsWith(prefix))
  return orphans.filter((key) => {
    if (isNamed(key)) {
      return false
    }
    const base = key.replace(PLURAL_SUFFIX_RE, '')
    return base === key || !isNamed(base)
  })
}

function printKeys(label, keys) {
  if (keys.length === 0) {
    return
  }
  console.error(`${label}:`)
  for (const key of keys.slice(0, 20)) {
    console.error(`  ${key}`)
  }
  if (keys.length > 20) {
    console.error(`  ...and ${keys.length - 20} more`)
  }
}

function printFallbackDrift(keys, extracted, english) {
  console.error(
    'Inline defaults differ from en.json. The catalog value is what renders, so editing a fallback alone changes nothing.\n' +
      'Set the en.json value to the new copy and update every locale catalog to match, or move the new copy to a new key.'
  )
  for (const key of keys.slice(0, 20)) {
    console.error(`  ${key}`)
    console.error(`    en.json: ${JSON.stringify(english.get(key))}`)
    console.error(`    source:  ${JSON.stringify(extracted.get(key))}`)
  }
  if (keys.length > 20) {
    console.error(`  ...and ${keys.length - 20} more`)
  }
}

async function extractToTemporaryCatalog(root, tempDir, files = undefined) {
  const cliPath = path.join(root, 'node_modules', 'i18next-cli', 'dist', 'esm', 'cli.js')
  const outputPattern = path.join(tempDir, '{{language}}.json')
  const inputList = path.join(tempDir, 'input-files.json')
  if (files) {
    await fs.writeFile(inputList, JSON.stringify(files))
  }
  // Treat extraction as check evidence, not another committed catalog feature authors must synchronize.
  const [
    { runProcess, runProcessSync },
    { describeProcessFailure },
    { resolvePinnedBunExecutable }
  ] = await Promise.all([
    import('@orca/process-host'),
    import('../../tool-invocation/process-failure-message.mjs'),
    import('../../tool-invocation/pinned-bun-executable.mjs')
  ])
  // Missing or unusable optional Bun keeps the existing parent runtime.
  const program = resolvePinnedBunExecutable(root, runProcessSync) ?? process.execPath
  const result = await runProcess({
    program,
    args: [cliPath, '--config', 'config/i18next.config.ts', 'extract', '--sync-primary', '--quiet'],
    cwd: root,
    env: {
      ...process.env,
      ORCA_I18N_EXTRACTION_OUTPUT: outputPattern.split(path.sep).join('/'),
      ORCA_I18N_EXTRACTION_INPUT_LIST: files ? inputList : ''
    },
    timeoutMs: null,
    maxOutputBytes: 1024 * 1024
  })
  if (result.code !== 0 || result.signal || result.timedOut || result.outputTruncated) {
    throw new Error(`Localization extraction failed: ${describeProcessFailure(result)}`)
  }
  return JSON.parse(await fs.readFile(path.join(tempDir, 'en.json'), 'utf8'))
}

/** `a.b.c.d` gives `a.b.c`, and shorter prefixes while they still name one feature. */
function keyPrefixes(key) {
  const segments = key.split('.')
  return segments
    .map((_, length) => segments.slice(0, length))
    .filter(({ length }) => length > 0 && (length === segments.length - 1 || length >= 3))
    .map((prefix) => prefix.join('.'))
}

/** The translation call files whose keys this branch can have changed, or null to read them all. */
function selectChangedCallFiles(root, englishCatalog, keyEvidence) {
  const change = readTranslationChange(root, EN_CATALOG_PATH.split(path.sep).join('/'))
  if (!change) {
    return null
  }
  const english = flattenCatalog(englishCatalog)
  const before = flattenCatalog(change.english)
  const editedKeys = [...new Set([...english.keys(), ...before.keys()])].filter(
    (key) => english.get(key) !== before.get(key)
  )
  const unnamed = findUnreferencedKeys([...english.keys()], new Map(), keyEvidence)
  // A call can assemble a key from its prefix, so files naming only the prefix must be extracted too.
  const names = [
    ...editedKeys.flatMap((key) => [key.replace(PLURAL_SUFFIX_RE, ''), ...keyPrefixes(key)]),
    ...unnamed.map((key) => key.slice(0, key.lastIndexOf('.')))
  ]
  const selected = new Set([...change.files, ...findFilesNaming(root, [...new Set(names)])])
  return keyEvidence.translationCallFiles.filter((file) => selected.has(file))
}

export async function main(root = process.cwd(), { changedOnly = false } = {}) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-i18next-extraction-'))

  try {
    const [englishCatalog, keyEvidence] = await Promise.all([
      fs.readFile(path.join(root, EN_CATALOG_PATH), 'utf8').then(JSON.parse),
      collectSourceKeyEvidence(root)
    ])
    const compare = async (files) => {
      const extractedCatalog =
        files?.length === 0 ? {} : await extractToTemporaryCatalog(root, tempDir, files)
      const result = compareExtraction(extractedCatalog, englishCatalog, keyEvidence.searchKeywords)
      const unreferenced = findUnreferencedKeys(result.orphans, result.extracted, keyEvidence)
      const failed = [
        result.missingFromEnglish,
        result.placeholderMismatches,
        result.fallbackDrift,
        unreferenced
      ].some((keys) => keys.length > 0)
      return { result, unreferenced, failed }
    }

    // glob would read these characters in a file name as a pattern.
    const canListFiles = !keyEvidence.translationCallFiles.some((file) =>
      /[*?[\]{}()!\\]/.test(file)
    )
    let outcome = null
    if (changedOnly && canListFiles) {
      const files =
        selectChangedCallFiles(root, englishCatalog, keyEvidence) ??
        keyEvidence.translationCallFiles
      console.log(
        `Reading ${files.length} of ${keyEvidence.translationCallFiles.length} files with translation calls.`
      )
      outcome = await compare(files)
    }
    // Only the full scan may report a failure.
    if (!outcome || outcome.failed) {
      outcome = await compare()
    }
    const { result, unreferenced, failed } = outcome

    console.log(
      `Extracted ${result.extracted.size} keys; ${result.dynamicDefaults.length} dynamic defaults are report-only, ${result.orphans.length} existing English entries are not statically referenced (${unreferenced.length} named nowhere in source), and ${result.fallbackDrift.length} inline defaults differ from en.json.`
    )

    if (result.missingFromEnglish.length > 0 || result.placeholderMismatches.length > 0) {
      printKeys('Extracted keys missing from en.json', result.missingFromEnglish)
      printKeys('Extracted defaults with incompatible placeholders', result.placeholderMismatches)
    }
    if (result.fallbackDrift.length > 0) {
      printFallbackDrift(result.fallbackDrift, result.extracted, result.english)
    }
    if (unreferenced.length > 0) {
      printKeys(
        'Catalog keys no source references. Delete them from every locale catalog and config/scripts/locale-*-overrides.*, then run `pnpm sync:localization-runtime-catalog`',
        unreferenced
      )
    }

    return failed ? 1 : 0
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(
    await main(process.cwd(), {
      changedOnly: process.argv.includes(CHANGED_ONLY_FLAG)
    })
  )
}
