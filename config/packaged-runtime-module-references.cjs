'use strict'

const { readFileSync, readdirSync, statSync } = require('node:fs')
const { isBuiltin } = require('node:module')
const { dirname, join, relative, resolve } = require('node:path')
const ts = require('typescript-api')

// Candidates only: a false match matters only if it names a file the prune deleted.
// The lookbehind skips member calls such as Buffer.from('...').
const MODULE_SPECIFIER_RE = /(?<![.\w$])(from|import|require)\s*\(?\s*['"]([^'"\s]+)['"]/g
const PACKAGE_SPECIFIER_RE = /^(?:@[\w.-]+\/)?[\w.-]+(?:\/|$)/
const JS_MODULE_FILE_RE = /\.(?:c|m)?js$/
const IMPORT_CONDITIONS = new Set(['node', 'import', 'default'])
const REQUIRE_CONDITIONS = new Set(['node', 'require', 'default'])

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    // Missing, or a matched string too long to be a path.
    return false
  }
}

function moduleFileCandidates(base) {
  return [base, `${base}.js`, `${base}.json`, `${base}.node`, join(base, 'index.js')]
}

function packageNameFromSpecifier(specifier) {
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/')
    return scope && name ? `${scope}/${name}` : specifier
  }
  return specifier.split('/')[0]
}

function isPackagedExternalSpecifier(specifier) {
  return (
    !specifier.startsWith('.') &&
    !specifier.startsWith('/') &&
    specifier !== 'electron' &&
    !isBuiltin(specifier)
  )
}

function conditionalTarget(target, conditions) {
  if (typeof target === 'string') {
    return target
  }
  if (Array.isArray(target)) {
    return target.map((fallback) => conditionalTarget(fallback, conditions)).find(Boolean) ?? null
  }
  if (target && typeof target === 'object') {
    for (const [condition, value] of Object.entries(target)) {
      if (conditions.has(condition)) {
        return conditionalTarget(value, conditions)
      }
    }
  }
  return null
}

// Node reads a sugar `exports` (string, array, or conditions object) as the '.' subpath.
function exportsBySubpath(exports) {
  if (exports === undefined || exports === null) {
    return null
  }
  const isSubpathMap =
    typeof exports === 'object' &&
    !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key.startsWith('.'))
  return isSubpathMap ? exports : { '.': exports }
}

/** Files Node loads for `subpath` ('.' or './x') of a package under each of `conditionSets`. */
function packageSubpathTargets(manifest, subpath, conditionSets) {
  const bySubpath = exportsBySubpath(manifest.exports)
  if (!bySubpath) {
    return [subpath === '.' ? manifest.main || 'index.js' : subpath]
  }
  return conditionSets
    .map((conditions) => conditionalTarget(bySubpath[subpath], conditions))
    .filter(Boolean)
}

function listPackageNames(nodeModulesDir) {
  return readdirSync(nodeModulesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      entry.name.startsWith('@')
        ? readdirSync(join(nodeModulesDir, entry.name)).map((name) => `${entry.name}/${name}`)
        : [entry.name]
    )
}

/** Relative paths of the files under `nodeModulesDir`; pass it to prunedRuntimeModuleReferences after pruning. */
function snapshotRuntimeModulePaths(nodeModulesDir) {
  return new Set(
    readdirSync(nodeModulesDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(nodeModulesDir, join(entry.parentPath, entry.name)))
  )
}

/**
 * The imports a pruned node_modules can no longer satisfy because pruning deleted their target.
 * Walks every package's Node entry points and the modules they reach; a target missing before
 * the prune too (an optional dependency, a try/catch fallback) is not the prune's doing.
 * `exemptPaths` (relative to `nodeModulesDir`) are deliberately pruned targets skipped only when
 * checking `package.json` export declarations, never when a retained JS module imports them.
 */
function prunedRuntimeModuleReferences(nodeModulesDir, pathsBeforePrune, exemptPaths = []) {
  const exempt = new Set(exemptPaths)
  const existedBeforePrune = (path, allowExempt = false) => {
    const relativePath = relative(nodeModulesDir, path)
    return pathsBeforePrune.has(relativePath) && !(allowExempt && exempt.has(relativePath))
  }
  const manifests = new Map()
  const readManifest = (packageName) => {
    if (!manifests.has(packageName)) {
      const manifestPath = join(nodeModulesDir, packageName, 'package.json')
      manifests.set(
        packageName,
        isFile(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null
      )
    }
    return manifests.get(packageName)
  }
  const problems = []
  const pending = []
  const visited = new Set()
  const follow = (importer, specifier, candidates, allowExempt = false) => {
    const found = candidates.find(isFile)
    if (found) {
      pending.push(found)
    } else if (candidates.some((candidate) => existedBeforePrune(candidate, allowExempt))) {
      problems.push(`${importer} -> ${specifier}`)
    }
  }
  const followPackage = (importer, specifier, conditionSets, allowExempt = false) => {
    const packageName = packageNameFromSpecifier(specifier)
    const manifest = readManifest(packageName)
    if (!manifest) {
      if (existedBeforePrune(join(nodeModulesDir, packageName, 'package.json'), allowExempt)) {
        problems.push(`${importer} -> ${specifier}`)
      }
      return
    }
    const subpath = `.${specifier.slice(packageName.length)}`
    for (const target of packageSubpathTargets(manifest, subpath, conditionSets)) {
      follow(
        importer,
        specifier,
        moduleFileCandidates(join(nodeModulesDir, packageName, target)),
        allowExempt
      )
    }
  }

  for (const packageName of listPackageNames(nodeModulesDir)) {
    const manifest = readManifest(packageName)
    const subpaths = manifest
      ? Object.keys(exportsBySubpath(manifest.exports) ?? { '.': null })
      : []
    // Wildcard subpaths name no single file to check.
    for (const subpath of subpaths.filter((key) => !key.includes('*'))) {
      followPackage(
        `${packageName}/package.json`,
        `${packageName}${subpath.slice(1)}`,
        [IMPORT_CONDITIONS, REQUIRE_CONDITIONS],
        true
      )
    }
  }
  while (pending.length > 0) {
    const file = pending.pop()
    if (visited.has(file) || !JS_MODULE_FILE_RE.test(file)) {
      continue
    }
    visited.add(file)
    const importer = relative(nodeModulesDir, file).replace(/\\/g, '/')
    const source = readFileSync(file, 'utf8')
    let parsed
    for (const match of source.matchAll(MODULE_SPECIFIER_RE)) {
      // Parse comment boundaries without treating slash sequences inside JavaScript literals as trivia.
      parsed ??= ts.createSourceFile(file, source, {
        languageVersion: ts.ScriptTarget.Latest,
        jsDocParsingMode: ts.JSDocParsingMode.ParseNone
      })
      if (ts.isInComment(parsed, match.index)) {
        continue
      }
      const [, keyword, specifier] = match
      if (/\.d\.[cm]?ts$/.test(specifier)) {
        continue
      }
      if (specifier.startsWith('.')) {
        follow(importer, specifier, moduleFileCandidates(resolve(dirname(file), specifier)))
      } else if (PACKAGE_SPECIFIER_RE.test(specifier) && isPackagedExternalSpecifier(specifier)) {
        followPackage(importer, specifier, [
          keyword === 'require' ? REQUIRE_CONDITIONS : IMPORT_CONDITIONS
        ])
      }
    }
  }
  return [...new Set(problems)].sort()
}

module.exports = {
  JS_MODULE_FILE_RE,
  isPackagedExternalSpecifier,
  packageNameFromSpecifier,
  prunedRuntimeModuleReferences,
  snapshotRuntimeModulePaths
}
