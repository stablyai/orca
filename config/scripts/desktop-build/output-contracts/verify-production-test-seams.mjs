#!/usr/bin/env node
// Guard that verifies shipped production JS (out/main, out/preload, out/renderer, and the orcad
// server bundle) contains none of the test-only seam symbols from production-test-seam-symbols.mjs.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PRODUCTION_TEST_SEAM_SYMBOLS } from './production-test-seam-symbols.mjs'

const JS_FILE_RE = /\.(?:c?js|mjs)$/
const PRELOAD_FOLDED_ORACLE_RE = /\blayoutCacheOracle\s*:\s*(?:false|!1)\b/

/** Electron-vite defaults to production unless --mode / -m selects a non-production mode (e.g. e2e). */
export function isProductionElectronViteBuild(argv = process.argv.slice(2)) {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--mode' || arg === '-m') {
      const next = argv[index + 1]
      return !next || next === 'production'
    }
    if (arg.startsWith('--mode=')) {
      return arg.slice('--mode='.length) === 'production'
    }
    if (arg.startsWith('-m=')) {
      return arg.slice('-m='.length) === 'production'
    }
  }
  return true
}

function collectJsFiles(targetPath) {
  if (!existsSync(targetPath)) {
    return []
  }
  const stat = statSync(targetPath)
  if (stat.isFile()) {
    return JS_FILE_RE.test(targetPath) ? [targetPath] : []
  }
  const files = []
  const stack = [targetPath]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile() && JS_FILE_RE.test(entry.name)) {
        files.push(fullPath)
      }
    }
  }
  files.sort()
  return files
}

function formatExcerpt(source, index, symbolLength) {
  const start = Math.max(0, index - 50)
  const end = Math.min(source.length, index + symbolLength + 50)
  return source.slice(start, end).replaceAll('\n', '\\n').replaceAll('\r', '')
}

export function scanFilesForTestSeams(filePaths, symbols = PRODUCTION_TEST_SEAM_SYMBOLS) {
  const violations = []
  const candidate = new RegExp(symbols.map(RegExp.escape).join('|'))
  for (const file of filePaths) {
    const source = readFileSync(file, 'utf8')
    if (!candidate.test(source)) {
      continue
    }
    // Report every symbol in declaration order, including overlapping names.
    for (const symbol of symbols) {
      const index = source.indexOf(symbol)
      if (index !== -1) {
        violations.push({
          file,
          symbol,
          excerpt: formatExcerpt(source, index, symbol.length)
        })
      }
    }
  }
  return violations
}

export function verifyProductionTestSeamsInTarget(
  targetPath,
  label,
  { root = process.cwd(), symbols = PRODUCTION_TEST_SEAM_SYMBOLS, checkPreloadFold = false } = {}
) {
  const files = collectJsFiles(targetPath)
  if (files.length === 0) {
    throw new Error(
      `[production-test-seams] ${label}: no shipped JS files found at ${relative(root, targetPath) || targetPath}`
    )
  }
  const violations = scanFilesForTestSeams(files, symbols)
  if (checkPreloadFold) {
    const preloadEntry = join(targetPath, 'index.js')
    if (!existsSync(preloadEntry)) {
      throw new Error(
        `[production-test-seams] ${label}: missing ${relative(root, preloadEntry) || preloadEntry}`
      )
    }
    const preloadSource = readFileSync(preloadEntry, 'utf8')
    if (!PRELOAD_FOLDED_ORACLE_RE.test(preloadSource)) {
      violations.push({
        file: preloadEntry,
        symbol: 'layoutCacheOracle (expected compile-time false in preload)',
        excerpt: 'layoutCacheOracle was not folded to false in out/preload/index.js'
      })
    }
  }
  if (violations.length > 0) {
    const details = violations
      .map(
        (v) => `  - [${v.symbol}] in ${relative(root, v.file) || v.file}\n    ...${v.excerpt}...`
      )
      .join('\n')
    throw new Error(
      `[production-test-seams] ${label}: found ${violations.length} test-only seam(s) in shipped production JS:\n${details}\n` +
        "Put test-only code behind `(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test')`: " +
        'inside an `if` block, or with `&&` for a value. ' +
        'Code after an early return can still ship, with its imports.'
    )
  }
  console.log(
    `[production-test-seams] ${label}: clean (${files.length} JS file(s), ${symbols.length} symbols checked)`
  )
  return { fileCount: files.length, symbolCount: symbols.length }
}

function runNodeScript(root, scriptRelativePath, env = process.env) {
  execFileSync(process.execPath, [join(root, scriptRelativePath)], {
    cwd: root,
    stdio: 'inherit',
    env
  })
}

function verifyAllTargets(root, orcadPath) {
  const targets = [
    { path: join(root, 'out', 'main'), label: 'out/main' },
    { path: join(root, 'out', 'preload'), label: 'out/preload', checkPreloadFold: true },
    { path: join(root, 'out', 'renderer'), label: 'out/renderer' },
    { path: orcadPath, label: 'orcad server bundle' }
  ]
  const failures = []
  for (const target of targets) {
    try {
      verifyProductionTestSeamsInTarget(target.path, target.label, {
        root,
        checkPreloadFold: Boolean(target.checkPreloadFold)
      })
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
    }
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n\n'))
  }
}

async function buildAndVerifyAll(root) {
  const cleanEnv = { ...process.env }
  delete cleanEnv.ORCA_E2E_BUILD
  delete cleanEnv.VITE_EXPOSE_STORE

  runNodeScript(
    root,
    'config/scripts/workspace-package-build/build-workspace-packages.mjs',
    cleanEnv
  )
  runNodeScript(
    root,
    'config/scripts/development/launch/run-electron-vite-targets-in-parallel.mjs',
    cleanEnv
  )

  const tempOrcadDir = mkdtempSync(join(tmpdir(), 'orca-prod-seams-orcad-'))
  try {
    const orcadOutfile = join(tempOrcadDir, 'orcad.js')
    const orcadBuildModule = pathToFileURL(
      join(root, 'config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs')
    ).href
    execFileSync(
      process.execPath,
      [
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        '--input-type=module',
        '-e',
        `const { buildOrcadEntry } = await import(${JSON.stringify(orcadBuildModule)}); await buildOrcadEntry(${JSON.stringify(orcadOutfile)});`
      ],
      { cwd: root, stdio: 'inherit', env: cleanEnv }
    )
    verifyAllTargets(root, orcadOutfile)
  } finally {
    rmSync(tempOrcadDir, { recursive: true, force: true })
  }
}

function argumentValue(argv, flag) {
  const index = argv.indexOf(flag)
  return index === -1 ? null : (argv[index + 1] ?? null)
}

async function main() {
  const argv = process.argv.slice(2)
  const root = process.cwd()
  if (argv.includes('--build')) {
    await buildAndVerifyAll(root)
    return
  }
  const orcadPath = argumentValue(argv, '--orcad') ?? join(root, 'out', 'orcad', 'orcad.js')
  verifyAllTargets(root, resolve(root, orcadPath))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
