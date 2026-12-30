import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { analysisSignature } from '../../static-analysis/clone-result-cache/analysis-signature.mjs'
import { changeStamp } from '../../static-analysis/clone-result-cache/change-stamp.mjs'
import { openCloneResultCache } from '../../static-analysis/clone-result-cache/clone-result-cache.mjs'
import { KO_KEY_OVERRIDES } from '../../locale-catalog/locale-ko-key-overrides.mjs'
import { LOCALIZATION_SURFACES } from './localization-surfaces.mjs'
import {
  collectLocalizationReferences,
  main as verifyCatalog,
  reportRawElementTranslationViolations
} from './verify-localization-catalog.mjs'
import { reportNewHashedKeys } from './verify-localization-catalog-hashed-keys.mjs'
import { main as verifyRuntimeCatalog } from './generate-runtime-required-english-catalog.mjs'
import {
  main as verifyProtectedCopyKeys,
  recordProtectedCopySource
} from './protected-copy-keys.mjs'

async function catalogFiles(root) {
  const { localesDir, runtimeRequiredPath } = LOCALIZATION_SURFACES.desktop
  const catalogs = (await fs.readdir(path.join(root, localesDir)))
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => path.join(localesDir, name))
  return [...catalogs, runtimeRequiredPath]
}

async function catalogStamps(root) {
  const files = await catalogFiles(root)
  return JSON.stringify(files.map((file) => [file, changeStamp(path.join(root, file))]))
}

/** Everything the two catalog checks read: each call's key and fallback, and the catalogs' bytes. */
async function catalogInputsKey(root, references) {
  const inputs = createHash('sha256').update(
    JSON.stringify([
      // As loaded: the checks use these, not what the file says by now.
      KO_KEY_OVERRIDES,
      [...new Set(references.map(({ key, fallback }) => JSON.stringify([key, fallback])))].sort()
    ])
  )
  for (const file of await catalogFiles(root)) {
    inputs.update(`\0${file}\0`).update(await fs.readFile(path.join(root, file)))
  }
  return inputs.digest('hex')
}

/** Checks the catalogs unless these exact inputs already passed. */
async function verifyCatalogsOnce(root, references, passes) {
  const stamps = await catalogStamps(root)
  const key = await catalogInputsKey(root, references)
  if (passes.get(key)) {
    console.log('Localization catalogs already passed with these inputs.')
    return 0
  }
  const codes = await Promise.all([
    verifyCatalog(root, {}, references),
    verifyRuntimeCatalog(root, [], references)
  ])
  // The checks read the catalogs again, so an edit meanwhile may have passed under another content's key.
  if (codes.every((code) => code === 0) && (await catalogStamps(root)) === stamps) {
    passes.set(key, true)
    passes.save()
  }
  return Math.max(...codes)
}

export async function main(root = process.cwd()) {
  // Opened before the slow scan: its name must describe the check code already loaded.
  const passes = openCloneResultCache(root, {
    name: 'localization-catalog-passes-v2',
    disableVariable: 'ORCA_LOCALIZATION_CATALOG_PASSES',
    signature: () => analysisSignature(import.meta.filename, ['typescript-api', 'jsonc-parser']),
    maxEntries: 500
  })
  // Share only this invocation's scan, never cached evidence from another checkout.
  const protectedSources = new Map()
  const references = await collectLocalizationReferences(
    root,
    LOCALIZATION_SURFACES.desktop.sourceRoots,
    (file, text) => recordProtectedCopySource(protectedSources, file, text)
  )
  if (reportRawElementTranslationViolations(references)) {
    return 1
  }
  const results = await Promise.allSettled([
    verifyCatalogsOnce(root, references, passes),
    verifyProtectedCopyKeys(root, [], protectedSources)
  ])
  // Not cached with the catalogs: the base and the pull request decide it too.
  let exitCode = reportNewHashedKeys(root, LOCALIZATION_SURFACES.desktop)
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error(result.reason)
      exitCode = 1
    } else if (result.value !== 0) {
      exitCode = 1
    }
  }
  return exitCode
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main())
}
