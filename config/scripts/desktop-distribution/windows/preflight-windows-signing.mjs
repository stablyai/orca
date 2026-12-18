#!/usr/bin/env node

// Cheap preflight validation executed BEFORE the first SignPath submission in sign-and-publish-windows.
// Fails fast on missing payload files, malformed updater manifests, broken inner-signing manifests,
// or missing repack/verification scripts so a broken run consumes zero SignPath quota.

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { parseArchesArg } from './windows-inner-signing-batch.mjs'

const UNINSTALLER_REL_PATH = 'uninstaller/orca-uninstaller.exe'

const DEFAULT_ARCH_LAYOUTS = [
  {
    arch: 'x64',
    unpackedDir: 'dist/win-unpacked',
    updateManifest: 'dist/latest.yml',
    installerName: 'orca-windows-setup.exe'
  },
  {
    arch: 'arm64',
    unpackedDir: 'dist/win-arm64-unpacked',
    updateManifest: 'dist/latest-arm64.yml',
    installerName: 'orca-windows-setup-arm64.exe'
  }
]

const REQUIRED_UNPACKED_FILES = [
  'Orca.exe',
  'resources/bin/orca.exe',
  'resources/bin/orca-agent-hook.exe',
  'resources/bin/orca-terminal-host.exe',
  'resources/elevate.exe'
]

const REQUIRED_REPO_SCRIPTS = [
  'config/electron-builder.config.cjs',
  'config/scripts/desktop-distribution/nsis/replace-cached-nsis-elevate.mjs',
  'config/scripts/desktop-distribution/windows/generate-windows-blockmap.mjs',
  'config/scripts/desktop-distribution/windows/verify-windows-payload-signatures.mjs',
  'config/scripts/archives/seven-zip/resolve-7za-path.mjs'
]

function toPosix(value) {
  return value.replaceAll('\\', '/')
}

function fromPosix(baseDir, posixRel) {
  return join(baseDir, ...posixRel.split('/'))
}

function readSigningList(listPath) {
  return readFileSync(listPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(toPosix)
}

function walkFiles(dir, predicate, results = []) {
  if (!existsSync(dir)) {
    return results
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      walkFiles(fullPath, predicate, results)
    } else if (entry.isFile() && predicate(fullPath, entry.name)) {
      results.push(fullPath)
    }
  }
  return results
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function validateUpdateManifestYaml(manifestPath, expectedInstaller, errors) {
  if (!existsSync(manifestPath)) {
    errors.push(`Missing Windows updater manifest: ${manifestPath}`)
    return
  }
  let parsed
  try {
    parsed = parseYaml(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    errors.push(`Invalid YAML in updater manifest ${manifestPath}: ${error.message}`)
    return
  }
  if (!parsed || typeof parsed !== 'object') {
    errors.push(`Updater manifest ${manifestPath} is empty or not an object`)
    return
  }
  if (!isNonEmptyString(parsed.version)) {
    errors.push(`Updater manifest ${manifestPath} is missing expected version field`)
  }
  if (!isNonEmptyString(parsed.sha512)) {
    errors.push(`Updater manifest ${manifestPath} is missing top-level sha512 field`)
  }
  const files = Array.isArray(parsed.files) ? parsed.files : []
  const fileEntry = expectedInstaller
    ? files.find((item) => item && typeof item === 'object' && item.url === expectedInstaller)
    : files[0]
  if (!fileEntry || typeof fileEntry !== 'object') {
    errors.push(
      `Updater manifest ${manifestPath} is missing files entry for ${expectedInstaller ?? 'installer'}`
    )
    return
  }
  if (!isNonEmptyString(fileEntry.sha512)) {
    errors.push(
      `Updater manifest ${manifestPath} files entry for ${fileEntry.url ?? 'installer'} is missing a populated sha512`
    )
  }
  if (!Number.isSafeInteger(fileEntry.size) || fileEntry.size <= 0) {
    errors.push(
      `Updater manifest ${manifestPath} files entry for ${fileEntry.url ?? 'installer'} is missing a positive integer size`
    )
  }
}

export function resolveArchLayouts(arches) {
  const selected = parseArchesArg(Array.isArray(arches) ? arches.join(',') : arches)
  return selected.map((arch) => {
    const layout = DEFAULT_ARCH_LAYOUTS.find((candidate) => candidate.arch === arch)
    if (!layout) {
      throw new Error(`Unsupported Windows architecture: ${arch}`)
    }
    return layout
  })
}

export function runWindowsSigningPreflight({
  workspaceDir,
  combinedStageDir = join(workspaceDir, 'combined-inner-stage'),
  manifestPath = join(workspaceDir, 'inner-signing-manifest.json'),
  cacheDir,
  shipsOrcadTemplate = false,
  archLayouts = DEFAULT_ARCH_LAYOUTS,
  checkRepoScripts = true
}) {
  const errors = []

  if (checkRepoScripts) {
    for (const relScript of REQUIRED_REPO_SCRIPTS) {
      if (!existsSync(fromPosix(workspaceDir, relScript))) {
        errors.push(`Missing required repack/verification script: ${relScript}`)
      }
    }
    if (shipsOrcadTemplate) {
      const hasNew = existsSync(
        fromPosix(
          workspaceDir,
          'config/scripts/orcad-distribution/template/packaged-orcad-template.cjs'
        )
      )
      const hasLegacy = existsSync(
        fromPosix(workspaceDir, 'config/scripts/packaged-orcad-template.cjs')
      )
      if (!hasNew && !hasLegacy) {
        errors.push(
          'Missing packaged-orcad-template.cjs reseal script while ships_orcad_template=true'
        )
      }
    }
  }

  let manifest = null
  if (!existsSync(manifestPath)) {
    errors.push(`Missing inner signing manifest: ${manifestPath}`)
  } else {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (error) {
      errors.push(`Invalid JSON in ${manifestPath}: ${error.message}`)
    }
  }

  let hasSignedEntries = false

  for (const { arch, unpackedDir, updateManifest, installerName } of archLayouts) {
    const absUnpackedDir = fromPosix(workspaceDir, unpackedDir)
    const absUpdateManifest = fromPosix(workspaceDir, updateManifest)
    validateUpdateManifestYaml(absUpdateManifest, installerName, errors)

    for (const reqRel of REQUIRED_UNPACKED_FILES) {
      if (!existsSync(fromPosix(absUnpackedDir, reqRel))) {
        errors.push(`[${arch}] Missing required unpacked file: ${unpackedDir}/${reqRel}`)
      }
    }

    if (shipsOrcadTemplate) {
      const templateDir = fromPosix(absUnpackedDir, 'resources/orcad-template')
      if (!existsSync(templateDir)) {
        errors.push(
          `[${arch}] Missing unpacked orcad-template directory: ${unpackedDir}/resources/orcad-template`
        )
      }
    }

    const listPath = join(workspaceDir, `inner-signing-list-${arch}.txt`)
    if (!existsSync(listPath)) {
      errors.push(`[${arch}] Missing inner signing list: ${listPath}`)
      continue
    }

    const listedRelPaths = readSigningList(listPath)
    if (!listedRelPaths.includes('Orca.exe')) {
      errors.push(`[${arch}] inner-signing-list-${arch}.txt does not include Orca.exe`)
    }
    if (!listedRelPaths.some((p) => p.endsWith('conpty_console_list.node'))) {
      errors.push(
        `[${arch}] inner-signing-list-${arch}.txt does not include conpty_console_list.node`
      )
    }
    for (const relPath of listedRelPaths) {
      if (!existsSync(fromPosix(absUnpackedDir, relPath))) {
        errors.push(`[${arch}] Listed PE missing from unpacked app: ${unpackedDir}/${relPath}`)
      }
    }

    const archEntries = manifest?.entries?.[arch]
    if (!archEntries || typeof archEntries !== 'object') {
      errors.push(`[${arch}] Missing manifest entries in ${manifestPath}`)
      continue
    }

    for (const relPath of [...listedRelPaths, UNINSTALLER_REL_PATH]) {
      const entry = archEntries[relPath]
      if (!entry) {
        errors.push(`[${arch}] Missing inner-signing-manifest entry for ${relPath}`)
        continue
      }
      if (entry.source === 'cache') {
        if (!entry.cacheFile || !cacheDir || !existsSync(join(cacheDir, entry.cacheFile))) {
          errors.push(
            `[${arch}] Manifest references cached PE for ${relPath} (${entry.cacheFile ?? 'unset'}), but file is missing from cacheDir`
          )
        }
      } else if (entry.source === 'signed') {
        hasSignedEntries = true
        if (!entry.stagedPath || !existsSync(fromPosix(combinedStageDir, entry.stagedPath))) {
          errors.push(
            `[${arch}] Manifest references staged PE for ${relPath} (${entry.stagedPath ?? 'unset'}), but file is missing from combined-inner-stage`
          )
        }
      } else {
        errors.push(`[${arch}] Unknown manifest source "${entry.source}" for ${relPath}`)
      }
    }
  }

  let needsSigning = hasSignedEntries
  if (manifest && Object.hasOwn(manifest, 'needsSigning')) {
    if (typeof manifest.needsSigning !== 'boolean') {
      errors.push(`Manifest needsSigning must be a boolean, got ${typeof manifest.needsSigning}`)
    } else if (manifest.needsSigning !== hasSignedEntries) {
      errors.push(
        `Manifest needsSigning (${String(manifest.needsSigning)}) contradicts manifest entries (hasSignedEntries=${String(hasSignedEntries)})`
      )
    } else {
      needsSigning = manifest.needsSigning
    }
  }

  if (needsSigning) {
    // combineInnerSigningBatch promotes the smallest cached .node/.exe on partial misses; preflight fails closed only if none exists.
    const stagedFiles = walkFiles(combinedStageDir, () => true)
    if (stagedFiles.length === 0) {
      errors.push('Manifest indicates inner signing is needed, but combined-inner-stage is empty')
    }
    const stagedNodes = stagedFiles.filter((file) => file.toLowerCase().endsWith('.node'))
    if (stagedNodes.length === 0) {
      errors.push(
        'combined-inner-stage contains no .node files; SignPath windows-inner-binaries-zip requires at least 1 **/*.node match'
      )
    }
    const stagedExes = stagedFiles.filter((file) => file.toLowerCase().endsWith('.exe'))
    if (stagedExes.length === 0) {
      errors.push(
        'combined-inner-stage contains no .exe files; SignPath windows-inner-binaries-zip requires at least 1 **/*.exe match'
      )
    }
  }

  return { ok: errors.length === 0, needsSigning, errors }
}

const isCliInvocation =
  Boolean(process.argv[1]) &&
  realpathSync(import.meta.filename) === realpathSync(resolve(process.argv[1]))

if (isCliInvocation) {
  const args = process.argv.slice(2)
  const getArg = (flag) => {
    const idx = args.indexOf(flag)
    return idx !== -1 ? (args[idx + 1] ?? '') : undefined
  }
  const workspaceDir = resolve(getArg('--workspace') ?? process.cwd())
  const cacheDir = getArg('--cache-dir') ? resolve(getArg('--cache-dir')) : undefined
  const shipsOrcadTemplate = getArg('--ships-orcad-template') === 'true'
  const archLayouts = resolveArchLayouts(getArg('--arches'))

  const result = runWindowsSigningPreflight({
    workspaceDir,
    cacheDir,
    shipsOrcadTemplate,
    archLayouts
  })

  if (!result.ok) {
    for (const err of result.errors) {
      process.stderr.write(`::error::[windows-signing-preflight] ${err}\n`)
    }
    process.exit(1)
  }

  console.log(
    `[windows-signing-preflight] OK (needsSigning=${result.needsSigning}, arches=${archLayouts.map((a) => a.arch).join(',')})`
  )
}
