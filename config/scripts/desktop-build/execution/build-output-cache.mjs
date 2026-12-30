import { execFileSync } from 'node:child_process'
import { hash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sharedCacheDirectory } from '../../static-analysis/clone-result-cache/clone-result-cache.mjs'

const BTRFS_SUPER_MAGIC = 0x9123683e
const CACHE_NAME = 'desktop-build-v2'
const MAX_OUTPUTS_PER_TARGET = 6
const MAX_AGE_MS = 3 * 24 * 60 * 60_000
const STAGING_MAX_AGE_MS = 60 * 60_000
// Filesystem timestamps can trail the clock by a tick.
const TIMESTAMP_SLACK_MS = 100
const TARGET_CONFIG = path.resolve(import.meta.dirname, '../../../electron-vite-target.config.cts')
const GIT_BUFFER = 64 * 1024 * 1024

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const COMMON_EXCLUSIONS = ['docs/', 'tests/', 'mobile/', '.github/']
const RENDERER_ONLY = /^src\/renderer\/(?!src\/i18n\/)/
/** Areas a target never bundles. A build that did use one is refused by `store`. */
const EXCLUDED_DIRECTORIES = {
  main: COMMON_EXCLUSIONS,
  preload: [...COMMON_EXCLUSIONS, 'src/main/', 'src/cli/', 'src/renderer/'],
  renderer: [...COMMON_EXCLUSIONS, 'src/main/', 'src/cli/']
}
const BUILD_CONFIG =
  /^(?:electron\.vite\.config\.ts|config\/[^/]+\.c?[jt]s|config\/build-plugins\/.+)$/
/** Differ per agent, and only launch policy and the entry smoke test's sentinels read them. */
const SESSION_VARIABLES = new Set([
  'ORCA_AGENT_SESSION_ID',
  'ORCA_BACKGROUND_LAUNCH',
  'ORCA_PANE_KEY',
  'ORCA_TERMINAL_HANDLE'
])
const VARIABLE = /\b(?:ORCA|VITE|NODE_ENV)[A-Z0-9_]*\b/g

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: GIT_BUFFER })
}

function names(listing) {
  return listing.split('\0').filter(Boolean)
}

function blobHash(file) {
  try {
    const bytes = fs.readFileSync(file)
    return hash('sha1', Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
  } catch {
    return null
  }
}

/** Git would follow pnpm's node_modules junctions on Windows, round in circles. */
function filesOutsideNodeModules(root, directory) {
  return fs.readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const file = `${directory}/${entry.name}`
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : filesOutsideNodeModules(root, file)
    }
    return entry.isFile() ? [file] : []
  })
}

function isInput(target, file) {
  return (
    !TEST_FILE.test(file) &&
    !(target === 'main' && RENDERER_ONLY.test(file)) &&
    !EXCLUDED_DIRECTORIES[target].some((directory) => file.startsWith(directory))
  )
}

/** Content hash by path: tracked, untracked, built workspace packages and Vite's ignored .env files. */
function readInputs(root, target) {
  const inputs = new Map()
  // A literal or case-insensitive pathspec override can exclude real inputs.
  const exclusions =
    process.env.GIT_LITERAL_PATHSPECS || process.env.GIT_ICASE_PATHSPECS
      ? []
      : EXCLUDED_DIRECTORIES[target].map((directory) => `:(top,exclude,literal)${directory}`)
  // Read mode, object and stage without splitting every record. The path itself can contain tabs.
  const index = git(root, ['ls-files', '-s', '-z', '--', ...exclusions])
  let start = 0
  while (start < index.length) {
    const tab = index.indexOf('\t', start)
    const end = index.indexOf('\0', start)
    if (tab === -1 || end <= tab) {
      throw new Error('Incomplete Git index listing')
    }
    const file = index.slice(tab + 1, end)
    if (isInput(target, file)) {
      const objectStart = index.indexOf(' ', start) + 1
      inputs.set(file, index.slice(objectStart, index.indexOf(' ', objectStart)))
    }
    start = end + 1
  }
  const environmentFiles = ['', 'src/renderer/'].flatMap((directory) =>
    fs
      .readdirSync(path.join(root, directory))
      .filter((name) => name.startsWith('.env'))
      .map((name) => directory + name)
  )
  const changed = [
    ...names(git(root, ['diff-files', '--name-only', '-z', '--', ...exclusions])),
    ...names(git(root, ['ls-files', '-o', '--exclude-standard', '-z', '--', ...exclusions])),
    ...filesOutsideNodeModules(root, 'src/packages').filter((file) => !inputs.has(file)),
    ...environmentFiles
  ]
  for (const file of new Set(changed)) {
    if (isInput(target, file)) {
      const content = blobHash(path.join(root, file))
      if (content) {
        inputs.set(file, content)
      } else {
        inputs.delete(file)
      }
    }
  }
  return inputs
}

/** Every variable the build configuration names, so a new one cannot be forgotten here. */
function buildVariables(root, inputs, env) {
  const named = new Set()
  for (const file of inputs.keys()) {
    if (BUILD_CONFIG.test(file)) {
      for (const [name] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(VARIABLE)) {
        named.add(name)
      }
    }
  }
  return Object.entries(env)
    .filter(([name]) => named.has(name) || name.startsWith('VITE_'))
    .filter(([name]) => !SESSION_VARIABLES.has(name))
    .sort(([a], [b]) => (a < b ? -1 : 1))
}

/** The build mode, or null when an argument could change the output in ways the key does not cover. */
function buildMode(args) {
  let mode = 'production'
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--mode') {
      mode = args[++index]
    } else if (args[index].startsWith('--mode=')) {
      mode = args[index].slice('--mode='.length)
    } else if (
      args[index] === '--config' &&
      args[index + 1] !== undefined &&
      path.resolve(args[index + 1]) === TARGET_CONFIG
    ) {
      index++
    } else if (args[index] !== '--ignoreConfigWarning') {
      return null
    }
  }
  return mode
}

export function canReuseBuildOutput(args, env = process.env) {
  return Boolean(
    !env.CI && !env.ORCA_BUILD_IDENTITY && env.ORCA_BUILD_OUTPUT_CACHE !== '0' && buildMode(args)
  )
}

function snapshot(root, target, args, env) {
  const inputs = readInputs(root, target)
  const key = hash(
    'sha256',
    JSON.stringify([
      target,
      buildMode(args),
      process.versions.node,
      process.platform,
      process.arch,
      buildVariables(root, inputs, env),
      fs.readFileSync(path.join(root, 'node_modules', '.pnpm', 'lock.yaml'), 'utf8'),
      [...inputs].sort(([a], [b]) => (a < b ? -1 : 1))
    ])
  )
  return { inputs, key, commit: git(root, ['rev-parse', 'HEAD']).trim() }
}

/** An edit undone before the build ended leaves the same content but a newer change time. */
function changedSince(root, files, since) {
  return [...files].some((file) => {
    const info = fs.statSync(path.join(root, file), { throwIfNoEntry: false })
    return !info || info.ctimeMs >= since
  })
}

function filesContaining(directory, text) {
  return fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => fs.readFileSync(file).includes(text))
    .map((file) => path.relative(directory, file))
}

// Keep Node's link handling. The recursive readdir option can descend into linked directories.
function regularFilesOnly(directory) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .every(
      (entry) =>
        entry.isFile() ||
        (entry.isDirectory() && regularFilesOnly(path.join(directory, entry.name)))
    )
}

// On Btrfs, Node's recursive copy writes every byte despite COPYFILE_FICLONE.
function copyTree(from, to) {
  if (
    process.platform === 'linux' &&
    fs.lstatSync(from).isDirectory() &&
    fs.statfsSync(from).type === BTRFS_SUPER_MAGIC &&
    regularFilesOnly(from)
  ) {
    fs.mkdirSync(path.dirname(to), { recursive: true })
    try {
      execFileSync('/bin/cp', ['--reflink=auto', '--preserve=mode', '-RT', '--', from, to], {
        stdio: 'ignore'
      })
      return
    } catch {
      // Both callers copy to a new staging directory. Discard any partial tree before retrying.
      fs.rmSync(to, { recursive: true, force: true })
    }
  }
  fs.cpSync(from, to, { recursive: true, mode: fs.constants.COPYFILE_FICLONE })
}

function removeOldOutputs(directory, target) {
  const outputs = fs
    .readdirSync(directory)
    .filter((name) => name.startsWith(`${target}-`))
    .map((name) => path.join(directory, name))
    .map((file) => ({ file, at: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.at - a.at)
  const isStaging = ({ file }) => file.endsWith('.staging')
  const surplus = outputs.filter((output) => !isStaging(output)).slice(MAX_OUTPUTS_PER_TARGET)
  const expired = outputs.filter(
    (output) => Date.now() - output.at > (isStaging(output) ? STAGING_MAX_AGE_MS : MAX_AGE_MS)
  )
  for (const { file } of new Set([...surplus, ...expired])) {
    fs.rmSync(file, { recursive: true, force: true })
  }
}

/**
 * One target's output, shared by the clone's worktrees and keyed by everything it is built from.
 * Returns null when it must not be used; any cache trouble only costs a normal build.
 */
export function openBuildOutput(checkout, target, args, env = process.env) {
  if (!target || !canReuseBuildOutput(args, env)) {
    return null
  }
  // Module ids are real paths.
  const root = fs.realpathSync(checkout)
  const startedAt = Date.now() - TIMESTAMP_SLACK_MS
  let directory
  let before
  try {
    directory = sharedCacheDirectory(root, CACHE_NAME, 'ORCA_BUILD_OUTPUT_CACHE')
    before = directory && snapshot(root, target, args, env)
  } catch {
    return null
  }
  if (!directory) {
    return null
  }
  const stored = path.join(directory, `${target}-${before.key}`)
  const output = path.join(root, 'out', target)
  const modulesFile = path.join(os.tmpdir(), `orca-build-modules-${randomUUID()}`)
  return {
    modulesFile,
    restore() {
      const staging = path.join(root, 'out', `.${target}-${randomUUID()}`)
      try {
        const { commit, commitFiles } = JSON.parse(
          fs.readFileSync(path.join(stored, 'build.json'), 'utf8')
        )
        copyTree(path.join(stored, 'output'), staging)
        // The commit is baked in only as text, so a new commit alone needs no rebuild.
        for (const file of commit === before.commit ? [] : commitFiles) {
          const text = fs.readFileSync(path.join(staging, file), 'utf8')
          fs.writeFileSync(path.join(staging, file), text.replaceAll(commit, before.commit))
        }
        fs.rmSync(output, { recursive: true, force: true, maxRetries: 3 })
        fs.renameSync(staging, output)
        fs.utimesSync(stored, new Date(), new Date())
        return true
      } catch {
        fs.rmSync(staging, { recursive: true, force: true })
        return false
      }
    },
    store() {
      const staging = `${stored}.${randomUUID()}.staging`
      try {
        const after = snapshot(root, target, args, env)
        if (
          after.key !== before.key ||
          after.commit !== before.commit ||
          changedSince(root, after.inputs.keys(), startedAt) ||
          fs.existsSync(stored)
        ) {
          return
        }
        const unhashed = fs
          .readFileSync(modulesFile, 'utf8')
          .split('\n')
          .map((id) => path.relative(root, id.split('?')[0]).split(path.sep).join('/'))
          .filter((file) => file && !file.startsWith('..') && !file.includes('node_modules/'))
          .find((file) => !after.inputs.has(file))
        if (unhashed) {
          console.log(`[build-cache] out/${target} not shared: it bundles ${unhashed}`)
          return
        }
        fs.mkdirSync(staging)
        copyTree(output, path.join(staging, 'output'))
        const build = { commit: after.commit, commitFiles: filesContaining(output, after.commit) }
        fs.writeFileSync(path.join(staging, 'build.json'), JSON.stringify(build))
        fs.renameSync(staging, stored)
        removeOldOutputs(directory, target)
      } catch {
        fs.rmSync(staging, { recursive: true, force: true })
      } finally {
        fs.rmSync(modulesFile, { force: true })
      }
    }
  }
}
