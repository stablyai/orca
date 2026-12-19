#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  CHECKOUT_DIFF_FLAGS,
  PNPM_DIFF_FLAGS,
  assertSourceDerivationsAgree,
  escapeRegExp,
  formatCheckFailure,
  normalizePnpmDiff,
  pnpmDiffEnvironment
} from './xterm-patch-text.mjs'

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dirname, '../../..', '..')
const MANIFEST_RELATIVE_PATH = path.join('config', 'patches', 'xterm-upstream.json')

export function stampVersionSource(source, version) {
  const stamped = source.replace(
    /export const XTERM_VERSION = '[^']+';/,
    `export const XTERM_VERSION = '${version}';`
  )
  if (stamped === source && !source.includes(`'${version}'`)) {
    throw new Error('Version stamp file does not declare XTERM_VERSION')
  }
  return stamped
}

// Verify published tarball’s source commit or a version bump can generate patches against the wrong tree.
export function assertPublishedCommit(publishedPackageJson, packageEntry, upstreamCommit) {
  if (publishedPackageJson.version !== packageEntry.version) {
    throw new Error(
      `${packageEntry.name}: registry served ${publishedPackageJson.version}, manifest pins ${packageEntry.version}`
    )
  }
  if (publishedPackageJson.commit !== upstreamCommit) {
    throw new Error(
      [
        `${packageEntry.name}@${packageEntry.version} was published from commit`,
        `  ${publishedPackageJson.commit ?? '(absent)'}`,
        `but ${MANIFEST_RELATIVE_PATH} pins`,
        `  ${upstreamCommit}`,
        'Update upstream.commit in the manifest to the published commit, then rerun with --write.'
      ].join('\n')
    )
  }
}

/** Guards the publish-order trap: a dev esbuild pass would silently de-minify lib/*.mjs. */
export function assertBuildStepsAllowed(manifest) {
  const forbidden = new Set(manifest.forbiddenBuildScripts?.scripts ?? [])
  for (const packageEntry of manifest.packages) {
    for (const step of packageEntry.build) {
      const script = step.command === 'npm' && step.args[0] === 'run' ? step.args[1] : undefined
      if (script !== undefined && forbidden.has(script)) {
        throw new Error(
          `${packageEntry.name}: build step \`npm run ${script}\` is forbidden. ${manifest.forbiddenBuildScripts.why}`
        )
      }
    }
  }
}

// Reject retired delete policy: its implementation is gone, and accepting it ships maps mismatched to bundle.
export const SOURCEMAP_POLICIES = new Set(['include', 'strip-url'])

export function stripSourceMappingUrlComment(source) {
  return source.replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]+(\r?\n)?$/, (_, eol = '') => eol)
}

/** An unrecognised policy is a manifest bug, not a default to fall through to. */
export function assertSourcemapPolicy(manifest) {
  const policy = manifest.sourcemaps?.policy
  if (!SOURCEMAP_POLICIES.has(policy)) {
    throw new Error(
      `sourcemaps.policy must be one of ${[...SOURCEMAP_POLICIES].join(', ')}, got ${JSON.stringify(policy)}`
    )
  }
  return policy
}

// Update lockfile with regenerated patch hash or frozen installs fail outside author’s warm store.
export function patchHash(patchText) {
  return createHash('sha256').update(patchText, 'utf8').digest('hex')
}

function lockfilePatchHashPattern(packageKey) {
  // Unscoped keys such as `node-pty@1.1.0` are emitted unquoted.
  return new RegExp(`(^  '?${escapeRegExp(packageKey)}'?: )([0-9a-f]{64})$`, 'm')
}

export function readLockfilePatchHash(lockfileText, packageKey) {
  const match = lockfilePatchHashPattern(packageKey).exec(lockfileText)
  if (!match) {
    throw new Error(`pnpm-lock.yaml has no patchedDependencies entry for '${packageKey}'`)
  }
  return match[2]
}

function lockfileResolutionHashPattern(packageKey) {
  const separator = packageKey.lastIndexOf('@')
  const name = escapeRegExp(packageKey.slice(0, separator))
  const version = escapeRegExp(packageKey.slice(separator + 1))
  // Replace both name@version(patch_hash=…) keys and bare version(patch_hash=…) resolution values.
  return new RegExp(`(?:${name}@|: )${version}\\(patch_hash=([0-9a-f]{64})\\)`, 'g')
}

// Update hash in every dependent resolution key, not just patchedDependencies, or cold CI stores diverge from warm installs.
export function readLockfileResolutionHashes(lockfileText, packageKey) {
  return Array.from(
    lockfileText.matchAll(lockfileResolutionHashPattern(packageKey)),
    (match) => match[1]
  )
}

/** False for a key the lockfile has never seen, which is the normal state mid version bump. */
export function lockfileHasPatchEntry(lockfileText, packageKey) {
  return lockfilePatchHashPattern(packageKey).test(lockfileText)
}

export function lockfilePatchHashIsStale(lockfileText, packageKey, hash) {
  return (
    readLockfilePatchHash(lockfileText, packageKey) !== hash ||
    readLockfileResolutionHashes(lockfileText, packageKey).some((value) => value !== hash)
  )
}

export function updateLockfilePatchHash(lockfileText, packageKey, hash) {
  readLockfilePatchHash(lockfileText, packageKey)
  return lockfileText
    .replace(lockfilePatchHashPattern(packageKey), `$1${hash}`)
    .replace(lockfileResolutionHashPattern(packageKey), (match, current) =>
      match.replace(`patch_hash=${current}`, `patch_hash=${hash}`)
    )
}

// Windows npm.cmd needs interpreter routing (CVE-2024-27980); execFile neither applies PATHEXT nor spawns .cmd without shell. Git/tar are executables.
const WINDOWS_SHIM_COMMANDS = new Set(['npm', 'npx', 'pnpm', 'yarn'])

function run(command, args, options = {}) {
  const shim = process.platform === 'win32' && WINDOWS_SHIM_COMMANDS.has(command)
  return execFileSync(shim ? `${command}.cmd` : command, args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
    shell: shim,
    ...options
  })
}

function listFilesRelative(root, base = root) {
  const files = []
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const absolute = path.join(base, entry.name)
    if (entry.isDirectory()) {
      files.push(...listFilesRelative(root, absolute))
    } else if (entry.isFile()) {
      files.push(path.relative(root, absolute))
    }
  }
  return files.sort()
}

function sameBytes(left, right) {
  return (
    statSync(left).size === statSync(right).size && readFileSync(left).equals(readFileSync(right))
  )
}

export function fetchPristinePackage(packageEntry, workDir) {
  const target = path.join(workDir, 'pristine', packageEntry.name.replace(/[@/]/g, '_'))
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  const spec = `${packageEntry.name}@${packageEntry.version}`
  const output = run('npm', ['pack', spec, '--pack-destination', target, '--silent'], {
    cwd: workDir
  })
  const tarball = path.join(target, output.trim().split('\n').at(-1).trim())
  run('tar', ['xzf', tarball, '-C', target])
  return path.join(target, 'package')
}

function hasCommit(root, commit) {
  try {
    return run('git', ['cat-file', '-t', commit], { cwd: root, stdio: 'pipe' }).trim() === 'commit'
  } catch {
    return false
  }
}

function ensureUpstreamCheckout(manifest, workDir) {
  const root = path.join(workDir, 'upstream')
  const { repository, commit } = manifest.upstream
  if (!existsSync(path.join(root, '.git'))) {
    mkdirSync(root, { recursive: true })
    run('git', ['init', '--quiet'], { cwd: root })
    run('git', ['remote', 'add', 'origin', repository], { cwd: root })
  }
  if (!hasCommit(root, commit)) {
    run('git', ['fetch', '--depth=1', 'origin', commit], { cwd: root, stdio: 'inherit' })
  }
  run('git', ['checkout', '--quiet', '--detach', commit], { cwd: root })
  run('git', ['reset', '--quiet', '--hard', commit], { cwd: root })
  return root
}

function ensureDependencies(upstreamRoot, manifest) {
  const lockfile = path.join(upstreamRoot, 'package-lock.json')
  const stamp = path.join(upstreamRoot, 'node_modules', '.orca-xterm-install-stamp')
  const want = `${manifest.upstream.commit}\n${statSync(lockfile).size}\n`
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === want) {
    assertToolchain(upstreamRoot, manifest)
    return
  }
  run('npm', ['ci'], {
    cwd: upstreamRoot,
    env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', PUPPETEER_SKIP_DOWNLOAD: '1' }
  })
  assertToolchain(upstreamRoot, manifest)
  writeFileSync(stamp, want)
}

function assertToolchain(upstreamRoot, manifest) {
  const expected = manifest.toolchain
  for (const [name, version] of Object.entries(expected)) {
    if (name === 'why') {
      continue
    }
    const installed = path.join(upstreamRoot, 'node_modules', name, 'package.json')
    if (!existsSync(installed)) {
      throw new Error(
        `Upstream install is missing ${name}. The pinned toolchain is no longer resolvable; see the tsgo note in docs/reference/xterm-patch-regeneration.md.`
      )
    }
    const actual = JSON.parse(readFileSync(installed, 'utf8')).version
    if (actual !== version) {
      throw new Error(
        `Upstream ${name} resolved to ${actual}, manifest expects ${version}. Update the toolchain block only together with a verified rebuild.`
      )
    }
  }
}

// Match published src to pinned commit except publish-time version stamp; mismatch invalidates generated hunks.
function assertPristineSourceMatches(pristineDir, upstreamRoot, packageEntry) {
  const stampFile = packageEntry.versionStampFile
  const sourceRoot = path.join(pristineDir, 'src')
  if (!existsSync(sourceRoot)) {
    return
  }
  const sourceDir = packageEntry.sourceDir ?? packageEntry.packageDir
  const drifted = listFilesRelative(sourceRoot)
    .map((relative) => path.join('src', relative))
    .filter((relative) => toPosix(relative) !== stampFile)
    .filter(
      (relative) =>
        !sameBytes(path.join(pristineDir, relative), path.join(upstreamRoot, sourceDir, relative))
    )
  if (drifted.length > 0) {
    throw new Error(
      `Published src/ does not match ${sourceDir} at the pinned commit: ${drifted.join(', ')}`
    )
  }
}

// Why: upstream addon scripts spell their tools `../../node_modules/.bin/x`, which cmd.exe refuses to execute.
function rewriteAddonToolPaths(upstreamRoot) {
  const addons = path.join(upstreamRoot, 'addons')
  for (const entry of readdirSync(addons, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const file = path.join(addons, entry.name, 'package.json')
    if (!existsSync(file)) {
      continue
    }
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
      pkg.scripts[name] = script.replaceAll(
        '../../node_modules/.bin/',
        '..\\..\\node_modules\\.bin\\'
      )
    }
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`)
  }
}

function buildPackage(upstreamRoot, packageEntry, manifest) {
  if (process.platform === 'win32') {
    rewriteAddonToolPaths(upstreamRoot)
  }
  const packageRoot = path.join(upstreamRoot, packageEntry.packageDir)
  const sourceRoot = path.join(upstreamRoot, packageEntry.sourceDir ?? packageEntry.packageDir)
  for (const root of new Set([packageRoot, sourceRoot])) {
    for (const directory of ['lib', 'lib-headless', 'out', 'out-esbuild']) {
      rmSync(path.join(root, directory), { recursive: true, force: true })
    }
  }
  if (packageEntry.versionStampFile) {
    const stampPath = path.join(sourceRoot, packageEntry.versionStampFile)
    writeFileSync(
      stampPath,
      stampVersionSource(readFileSync(stampPath, 'utf8'), packageEntry.version)
    )
  }
  assertBuildStepsAllowed(manifest)
  for (const step of packageEntry.build) {
    run(step.command, step.args, { cwd: path.join(packageRoot, step.cwd), stdio: 'inherit' })
  }
}

/** Proves the pinned toolchain still reproduces the untouched published bundles. */
function assertReproducesPristineBundles(pristineDir, upstreamRoot, packageEntry) {
  const packageRoot = path.join(upstreamRoot, packageEntry.packageDir)
  const drifted = listFilesRelative(pristineDir)
    .filter((relative) =>
      packageEntry.generatedPaths.some((prefix) => toPosix(relative).startsWith(prefix))
    )
    .filter(
      (relative) => !sameBytes(path.join(pristineDir, relative), path.join(packageRoot, relative))
    )
  if (drifted.length > 0) {
    throw new Error(
      [
        `Rebuilding ${packageEntry.name}@${packageEntry.version} from the pinned commit did not reproduce the published bundles:`,
        ...drifted.map((relative) => `  ${relative}`),
        '',
        'Refusing to emit a patch. Either the toolchain drifted or the build ran in the',
        'wrong order (a dev `npm run setup` pass de-minifies lib/*.mjs).'
      ].join('\n')
    )
  }
}

function toPosix(value) {
  return value.split(path.sep).join('/')
}

function overlayBuildOutput(pristineDir, upstreamRoot, packageEntry, destination, sourcemapPolicy) {
  rmSync(destination, { recursive: true, force: true })
  cpSync(pristineDir, destination, { recursive: true })
  const packageRoot = path.join(upstreamRoot, packageEntry.packageDir)
  for (const relative of listFilesRelative(pristineDir)) {
    // Exclude registry version/commit stamp: build tree cannot reproduce it and patch must not change it.
    if (relative === 'package.json') {
      continue
    }
    const built = path.join(packageRoot, relative)
    if (!existsSync(built)) {
      throw new Error(`Published file has no build-tree counterpart: ${relative}`)
    }
    const posixRelative = toPosix(relative)
    const isGenerated = packageEntry.generatedPaths.some((prefix) =>
      posixRelative.startsWith(prefix)
    )
    if (sourcemapPolicy === 'strip-url' && isGenerated && posixRelative.endsWith('.map')) {
      continue
    }
    const destPath = path.join(destination, relative)
    if (sourcemapPolicy === 'strip-url' && isGenerated && /\.m?js$/.test(posixRelative)) {
      writeFileSync(destPath, stripSourceMappingUrlComment(readFileSync(built, 'utf8')))
      continue
    }
    copyFileSync(built, destPath)
  }
}

function diffFolders(folderA, folderB) {
  // Why: Git C-quotes a backslash path in the header, which normalizePnpmDiff cannot strip on Windows.
  const posix = (folder) => folder.replace(/\\/g, '/')
  let stdout
  try {
    stdout = execFileSync('git', [...PNPM_DIFF_FLAGS, posix(folderA), posix(folderB)], {
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      env: pnpmDiffEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    // `git diff --no-index` exits 1 whenever it finds differences.
    if (error.status !== 1 || error.stderr?.length > 0) {
      throw error
    }
    stdout = error.stdout
  }
  return normalizePnpmDiff(stdout, folderA, folderB)
}

/** The source of truth for the hand-written half: what the checkout itself holds. */
function diffCheckoutSource(packageRoot) {
  return run('git', [...CHECKOUT_DIFF_FLAGS, 'src/'], {
    cwd: packageRoot,
    env: pnpmDiffEnvironment(),
    maxBuffer: 64 * 1024 * 1024
  })
}

function regeneratePackage(packageEntry, manifest, context) {
  const { workDir, repoRoot } = context
  const pristineDir = fetchPristinePackage(packageEntry, workDir)
  const published = JSON.parse(readFileSync(path.join(pristineDir, 'package.json'), 'utf8'))
  assertPublishedCommit(published, packageEntry, manifest.upstream.commit)

  const upstreamRoot = ensureUpstreamCheckout(manifest, workDir)
  ensureDependencies(upstreamRoot, manifest)
  assertPristineSourceMatches(pristineDir, upstreamRoot, packageEntry)

  buildPackage(upstreamRoot, packageEntry, manifest)
  assertReproducesPristineBundles(pristineDir, upstreamRoot, packageEntry)

  run('git', ['reset', '--quiet', '--hard', manifest.upstream.commit], { cwd: upstreamRoot })
  const sourceDir = toPosix(packageEntry.sourceDir ?? packageEntry.packageDir)
  run(
    'git',
    [
      'apply',
      '--whitespace=nowarn',
      ...(sourceDir === '.' ? [] : [`--directory=${sourceDir}`]),
      path.join(repoRoot, packageEntry.sourcePatch)
    ],
    { cwd: upstreamRoot }
  )
  buildPackage(upstreamRoot, packageEntry, manifest)

  const patchedDir = path.join(workDir, 'patched', packageEntry.name.replace(/[@/]/g, '_'))
  overlayBuildOutput(
    pristineDir,
    upstreamRoot,
    packageEntry,
    patchedDir,
    assertSourcemapPolicy(manifest)
  )

  // Leave checkout at pinned commit plus source patch, without publish-time stamp, so git diff remains the source patch alone.
  if (packageEntry.versionStampFile) {
    run('git', ['checkout', '--', packageEntry.versionStampFile], {
      cwd: path.join(upstreamRoot, sourceDir)
    })
  }

  const source = diffCheckoutSource(path.join(upstreamRoot, sourceDir))
  if (source.trim().length === 0) {
    throw new Error(
      `${packageEntry.name}: applying ${packageEntry.sourcePatch} left the checkout unchanged. ` +
        'git apply reports success when it skips every hunk, so this is a path-rooting bug, ' +
        'not an empty patch.'
    )
  }
  const patch = diffFolders(pristineDir, patchedDir)
  if (existsSync(path.join(pristineDir, 'src'))) {
    assertSourceDerivationsAgree(source, patch)
  }
  return { patch, source }
}

export function regenerateXtermPatches({
  mode,
  repoRoot = DEFAULT_REPO_ROOT,
  workDir = path.join(tmpdir(), 'orca-xterm-patch-build'),
  log = console.info
} = {}) {
  const manifest = JSON.parse(readFileSync(path.join(repoRoot, MANIFEST_RELATIVE_PATH), 'utf8'))
  assertBuildStepsAllowed(manifest)
  assertSourcemapPolicy(manifest)
  mkdirSync(workDir, { recursive: true })

  const lockfilePath = path.join(repoRoot, 'pnpm-lock.yaml')
  let lockfile = readFileSync(lockfilePath, 'utf8')
  let lockfileChanged = false

  const failures = []
  const pendingInstall = []
  for (const packageEntry of manifest.packages) {
    const shortCommit = manifest.upstream.commit.slice(0, 12)
    log(`${packageEntry.name}@${packageEntry.version}: regenerating from ${shortCommit}`)
    const { patch: regenerated, source: canonicalSource } = regeneratePackage(
      packageEntry,
      manifest,
      { workDir, repoRoot }
    )
    const patchPath = path.join(repoRoot, packageEntry.patch)
    const sourcePatchPath = path.join(repoRoot, packageEntry.sourcePatch)
    const packageKey = `${packageEntry.name}@${packageEntry.version}`
    const hash = patchHash(regenerated)

    if (mode === 'write') {
      writeFileSync(patchPath, regenerated)
      writeFileSync(sourcePatchPath, canonicalSource)
      log(`  wrote ${packageEntry.patch} (${Buffer.byteLength(regenerated)} bytes)`)
      log(`  wrote ${packageEntry.sourcePatch} (${Buffer.byteLength(canonicalSource)} bytes)`)
      if (!lockfileHasPatchEntry(lockfile, packageKey)) {
        pendingInstall.push(packageKey)
        log(`  pnpm-lock.yaml has no entry for ${packageKey} yet; run pnpm install`)
      } else if (lockfilePatchHashIsStale(lockfile, packageKey, hash)) {
        lockfile = updateLockfilePatchHash(lockfile, packageKey, hash)
        lockfileChanged = true
        log(`  updated pnpm-lock.yaml patch hash to ${hash}`)
      }
      continue
    }

    if (!lockfileHasPatchEntry(lockfile, packageKey)) {
      failures.push(
        `${packageKey}: pnpm-lock.yaml has no patchedDependencies entry. Run pnpm install.`
      )
    } else if (lockfilePatchHashIsStale(lockfile, packageKey, hash)) {
      const stale = Array.from(
        new Set(readLockfileResolutionHashes(lockfile, packageKey).filter((v) => v !== hash))
      )
      failures.push(
        [
          `${packageKey}: pnpm-lock.yaml records a stale patch hash.`,
          `  patchedDependencies: ${readLockfilePatchHash(lockfile, packageKey)}`,
          `  resolution keys:     ${stale.length > 0 ? stale.join(', ') : 'in sync'}`,
          `  patch:               ${hash}`,
          '',
          'pnpm keys the patched package by the sha256 of the patch file, so',
          '`pnpm install --frozen-lockfile` will fail. Rerun with --write.'
        ].join('\n')
      )
    }

    const committed = readFileSync(patchPath, 'utf8')
    if (committed !== regenerated) {
      failures.push(
        formatCheckFailure({
          name: packageEntry.name,
          patchPath: packageEntry.patch,
          committed,
          regenerated
        })
      )
      continue
    }
    const committedSource = readFileSync(sourcePatchPath, 'utf8')
    if (committedSource !== canonicalSource) {
      failures.push(
        formatCheckFailure({
          name: packageEntry.name,
          patchPath: packageEntry.sourcePatch,
          committed: committedSource,
          regenerated: canonicalSource
        })
      )
      continue
    }
    log(`  in sync (${Buffer.byteLength(regenerated)} bytes)`)
  }

  if (lockfileChanged) {
    writeFileSync(lockfilePath, lockfile)
  }
  if (pendingInstall.length > 0) {
    log(
      `\nRun pnpm install to key the lockfile to the new patches: ${pendingInstall.join(', ')}\n` +
        'Then rerun with --check, which is the authority on the lockfile.'
    )
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n\n'))
  }
}

const USAGE =
  'Usage: regenerate-xterm-patches.mjs [--check | --write] [--work-dir=<path>]\n' +
  '  --check (default) verifies the shipped patches match the pinned upstream build;\n' +
  '  --write regenerates them from config/patches/xterm-src/. Build outside this repo:\n' +
  '  tsc otherwise walks up into our node_modules. See\n' +
  '  docs/reference/xterm-patch-regeneration.md.'

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.info(USAGE)
    return
  }
  // Reject unknown flags or default --check would silently launch full upstream build.
  const known = (v) =>
    !v.startsWith('-') || ['--write', '--check'].includes(v) || v.startsWith('--work-dir=')
  const unknown = argv.filter((value) => !known(value))
  if (unknown.length > 0) {
    throw new Error(`Unknown option: ${unknown.join(', ')}\n${USAGE}`)
  }
  const write = argv.includes('--write')
  const check = argv.includes('--check') || !write
  if (write && argv.includes('--check')) {
    throw new Error('Pass either --write or --check, not both')
  }
  const workDirArgument = argv.find((value) => value.startsWith('--work-dir='))
  regenerateXtermPatches({
    mode: write ? 'write' : 'check',
    workDir: workDirArgument ? path.resolve(workDirArgument.slice('--work-dir='.length)) : undefined
  })
  if (check) {
    console.info('xterm patches are in sync with the pinned upstream build.')
  }
}

// realpathSync so a symlinked checkout path still registers as a direct run.
const invokedPath = process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : null
if (invokedPath === import.meta.url) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`\n${error.message}\n`)
    process.exit(1)
  }
}
