const { existsSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join, relative, sep } = require('node:path')
const esbuild = require('esbuild')
const { JS_MODULE_FILE_RE } = require('./packaged-runtime-module-references.cjs')
const {
  ORCAD_TEMPLATE_MANIFEST_FILENAME
} = require('../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')

function readProtectedOrcadNodeModulePaths(resourcesDir) {
  const manifestPath = join(resourcesDir, 'orcad-template', ORCAD_TEMPLATE_MANIFEST_FILENAME)
  if (!existsSync(manifestPath)) {
    return new Set()
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const protectedPaths = new Set()
  // Keep any node_modules file that orcad-template can deduplicate against or already references by SHA-256.
  for (const filename of Object.keys(manifest.commonSha256 ?? {})) {
    if (filename.startsWith('node_modules/')) {
      protectedPaths.add(filename)
    }
  }
  for (const sharedRel of Object.values(manifest.packagedCommonPaths ?? {})) {
    if (sharedRel.startsWith('node_modules/')) {
      protectedPaths.add(sharedRel)
    }
  }
  return protectedPaths
}

function walkJsFiles(directory, acc = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      continue
    }
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      walkJsFiles(entryPath, acc)
    } else if (entry.isFile() && JS_MODULE_FILE_RE.test(entry.name)) {
      acc.push(entryPath)
    }
  }
  return acc
}

/**
 * Minifies unpacked JS modules in `Resources/node_modules` with esbuild (whitespace + syntax only,
 * preserving identifiers for stack traces and reflection), skipping files referenced by orcad-template.
 */
function minifyPackagedRuntimeNodeModules(resourcesDir) {
  const nodeModulesDir = join(resourcesDir, 'node_modules')
  if (!existsSync(nodeModulesDir)) {
    return { minifiedFiles: 0, savedBytes: 0 }
  }
  const protectedPaths = readProtectedOrcadNodeModulePaths(resourcesDir)
  let minifiedFiles = 0
  let savedBytes = 0

  for (const filePath of walkJsFiles(nodeModulesDir)) {
    const relPath = relative(resourcesDir, filePath).split(sep).join('/')
    if (protectedPaths.has(relPath)) {
      continue
    }
    const source = readFileSync(filePath, 'utf8')
    const sourceBytes = Buffer.byteLength(source, 'utf8')
    let code
    try {
      ;({ code } = esbuild.transformSync(source, {
        loader: 'js',
        target: 'node20',
        minifyWhitespace: true,
        minifySyntax: true,
        minifyIdentifiers: false
      }))
    } catch (error) {
      console.warn(
        `[minify-packaged-runtime-node-modules] skipped ${relPath}: ${error instanceof Error ? error.message : String(error)}`
      )
      continue
    }
    const minifiedBytes = Buffer.byteLength(code, 'utf8')
    if (minifiedBytes < sourceBytes) {
      writeFileSync(filePath, code, 'utf8')
      minifiedFiles += 1
      savedBytes += sourceBytes - minifiedBytes
    }
  }

  if (minifiedFiles > 0) {
    console.log(
      `[minify-packaged-runtime-node-modules] OK — minified ${minifiedFiles} file(s) (-${(savedBytes / (1024 * 1024)).toFixed(2)} MiB)`
    )
  }
  return { minifiedFiles, savedBytes }
}

module.exports = {
  minifyPackagedRuntimeNodeModules
}
