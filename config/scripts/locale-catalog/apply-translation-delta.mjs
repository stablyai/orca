import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { repairTranslatedValue } from './locale-translation-policy.mjs'
import { interpolationVariablesMatch } from './locale-plural-forms.mjs'
import { readLocalizationSurface } from '../localization/catalog-validation/localization-surfaces.mjs'

const SUPPORTED_LOCALES = new Set(['de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'tr', 'zh', 'zh-Hant'])
const PLACEHOLDER_RE = /\{\{[^}]+\}\}/g
const PLURAL_KEY_RE = /^(.*_)(?:zero|one|two|few|many|other)$/
const PLURAL_FORMS = ['zero', 'one', 'two', 'few', 'many', 'other']

function placeholders(value) {
  return [...(value.match(PLACEHOLDER_RE) ?? [])].sort()
}

function getEntry(catalog, key) {
  return key
    .split('.')
    .reduce((cursor, part) => (typeof cursor === 'object' ? cursor?.[part] : undefined), catalog)
}

// A new name goes where en.json has it. At the end of a group, two pull requests would conflict.
function insertInEnglishOrder(group, englishGroup, name, value) {
  const englishNames = Object.keys(englishGroup)
  const base = PLURAL_KEY_RE.exec(name)?.[1]
  // ru few/many are not in en.json, so they follow the forms that are there, or `_other`'s place.
  const before = englishNames.includes(name)
    ? englishNames.slice(0, englishNames.indexOf(name)).findLast((key) => Object.hasOwn(group, key))
    : (Object.keys(group).findLast((key) => PLURAL_KEY_RE.exec(key)?.[1] === base) ??
      englishNames
        .slice(0, englishNames.indexOf(`${base}other`))
        .findLast((key) => Object.hasOwn(group, key)))
  const following = Object.entries(group).slice(Object.keys(group).indexOf(before) + 1)
  for (const [key] of following) {
    delete group[key]
  }
  group[name] = value
  for (const [key, text] of following) {
    group[key] = text
  }
}

function setEntry(catalog, key, value, enCatalog) {
  const parts = key.split('.')
  let group = catalog
  let englishGroup = enCatalog
  for (const [index, part] of parts.entries()) {
    const isText = index === parts.length - 1
    if (!Object.hasOwn(group, part)) {
      insertInEnglishOrder(group, englishGroup, part, isText ? value : {})
    } else if (isText) {
      group[part] = value
    }
    group = group[part]
    englishGroup = englishGroup[part]
  }
}

function getEn(catalog, key, locale) {
  // Why: locales with more CLDR plural categories than English (ru few/many) translate from `_other`.
  const plural = /^(.*)_(zero|one|two|few|many|other)$/.exec(key)
  const value =
    getEntry(catalog, key) ??
    (plural && new Intl.PluralRules(locale).resolvedOptions().pluralCategories.includes(plural[2])
      ? getEntry(catalog, `${plural[1]}_other`)
      : undefined)
  if (typeof value !== 'string') {
    throw new Error(`en.json has no string entry for ${key}`)
  }
  return value
}

// Forms only a locale has (ru few/many) translate English's `_other`.
function keysTranslating(enCatalog, enKey) {
  if (!enKey.endsWith('_other')) {
    return [enKey]
  }
  const base = enKey.slice(0, -'other'.length)
  const localeOnly = PLURAL_FORMS.map((form) => base + form).filter(
    (key) => getEntry(enCatalog, key) === undefined
  )
  return [enKey, ...localeOnly]
}

function rewordEnglish(enCatalog, entries, syncCommand) {
  const reworded = []
  for (const [key, value] of Object.entries(entries)) {
    const current = getEntry(enCatalog, key)
    if (typeof current !== 'string') {
      throw new Error(
        `en.json has no text ${key}. Write new English text in the source, then run \`${syncCommand}\`.`
      )
    }
    if (current !== value) {
      setEntry(enCatalog, key, value, enCatalog)
      reworded.push(key)
    }
  }
  return reworded
}

function requireEveryTranslation(enCatalog, rewordedKeys, catalogs, translations) {
  const missing = {}
  for (const key of rewordedKeys.flatMap((enKey) => keysTranslating(enCatalog, enKey))) {
    for (const [locale, catalog] of catalogs) {
      const present = getEntry(catalog, key)
      if (present !== undefined && translations[locale]?.[key] === undefined) {
        missing[locale] = { ...missing[locale], [key]: present }
      }
    }
  }
  if (Object.keys(missing).length > 0) {
    throw new Error(
      `New English text needs these translations in the same file. Reword them, or repeat them where they still fit:\n${JSON.stringify(missing, null, 2)}`
    )
  }
}

function requireEveryPluralForm(enCatalog, catalog, locale, keys) {
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories
  for (const key of keys) {
    const base = PLURAL_KEY_RE.exec(key)?.[1]
    if (!base || getEntry(enCatalog, `${base}other`) === undefined) {
      continue
    }
    const missing = categories.filter((form) => getEntry(catalog, base + form) === undefined)
    if (missing.length > 0) {
      throw new Error(
        `[${locale}] ${key} is a plural; also give ${missing.map((form) => base + form).join(', ')}`
      )
    }
  }
}

function applyTranslations(enCatalog, catalog, locale, entries, { replace, repair }) {
  const written = []
  let skipped = 0
  for (const [key, rawValue] of Object.entries(entries)) {
    if (!replace && getEntry(catalog, key) !== undefined) {
      console.log(`[${locale}] already present, skip (--replace rewords it): ${key}`)
      skipped += 1
      continue
    }
    const enValue = getEn(enCatalog, key, locale)
    const matchesEnglish = (value) =>
      interpolationVariablesMatch(key, placeholders(enValue), placeholders(value))
    if (!matchesEnglish(rawValue)) {
      throw new Error(
        `[${locale}] placeholder mismatch for ${key}: en=${placeholders(enValue).join('|')} vs locale=${placeholders(rawValue).join('|')}`
      )
    }
    const value = repair
      ? repairTranslatedValue({ key, enValue, localeValue: rawValue, locale })
      : rawValue
    if (!matchesEnglish(value)) {
      throw new Error(`[${locale}] repair broke placeholders for ${key}: ${JSON.stringify(value)}`)
    }
    if (value !== rawValue) {
      console.log(
        `[${locale}] policy repair adjusted ${key}: ${JSON.stringify(rawValue)} -> ${JSON.stringify(value)}`
      )
    }
    setEntry(catalog, key, value, enCatalog)
    written.push(key)
  }
  return { written, skipped }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      surface: { type: 'string', default: 'desktop' },
      replace: { type: 'boolean', default: false }
    }
  })
  const { replace } = values
  const surface = readLocalizationSurface(['--surface', values.surface])
  const isPlainDesktopRun = values.surface === 'desktop' && !replace
  const localesDir = path.join(process.cwd(), surface.localesDir)
  const readCatalog = async (locale) =>
    JSON.parse(await fs.readFile(path.join(localesDir, `${locale}.json`), 'utf8'))
  const { en: english, ...translations } = JSON.parse(
    await fs.readFile(positionals[0] ?? '/tmp/translations.json', 'utf8')
  )

  for (const [locale, entries] of Object.entries({ en: english ?? {}, ...translations })) {
    // Why: the locale becomes a path segment, so an unchecked key could write outside the folder.
    if (locale !== 'en' && !SUPPORTED_LOCALES.has(locale)) {
      throw new Error(`Unsupported locale: ${locale}`)
    }
    for (const [key, value] of Object.entries(entries)) {
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`[${locale}] no text for ${key}`)
      }
    }
  }
  if (english && !replace) {
    throw new Error('Pass --replace to change English text')
  }

  const enCatalog = await readCatalog('en')
  const catalogs = new Map()
  for (const locale of english ? SUPPORTED_LOCALES : Object.keys(translations)) {
    catalogs.set(locale, await readCatalog(locale))
  }
  const rewordedKeys = rewordEnglish(enCatalog, english ?? {}, surface.syncCatalogCommand)
  requireEveryTranslation(enCatalog, rewordedKeys, catalogs, translations)

  const results = []
  if (rewordedKeys.length > 0) {
    results.push(['en', enCatalog, rewordedKeys.length, 0])
  }
  for (const [locale, entries] of Object.entries(translations)) {
    const catalog = catalogs.get(locale)
    const { written, skipped } = applyTranslations(enCatalog, catalog, locale, entries, {
      replace,
      // The policy patches machine translations for the desktop; --replace writes what you chose.
      repair: isPlainDesktopRun
    })
    // There the sync command fills missing forms from `_other`.
    if (!isPlainDesktopRun) {
      requireEveryPluralForm(enCatalog, catalog, locale, written)
    }
    results.push([locale, catalog, written.length, skipped])
  }

  for (const [locale, catalog, count, skipped] of results) {
    // Why: write-then-rename so an interrupted run can't leave the catalog truncated.
    const localePath = path.join(localesDir, `${locale}.json`)
    const tmpPath = `${localePath}.${process.pid}.tmp`
    await fs.writeFile(tmpPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
    await fs.rename(tmpPath, localePath)
    console.log(`[${locale}] ${replace ? 'wrote' : 'added'} ${count}, skipped ${skipped}`)
  }
}

await main()
