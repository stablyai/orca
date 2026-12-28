import { createHash, hash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { resolveBuildSourceCommit } from '../scripts/build-identity/build-source-commit.mjs'

const RECORD = 'ORCA_DEV_BUNDLE_RECORD'
const MANIFEST = '.cache/vite/dev-bundles.json'
// An edit undone before the build ends still leaves a newer ctime. Allow for clock granularity.
const TIMESTAMP_SLACK_MS = 100
const SOURCE_DIRS = ['src', 'cloud/packages', 'native/windows-security', 'resources', 'config']
const INPUTS = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'electron.vite.config.ts',
  'node_modules/.pnpm/lock.yaml',
  'node_modules/.modules.yaml'
]

function checkDirectory(directory, since) {
  const info = fs.lstatSync(directory)
  if (!info.isDirectory() || info.ctimeMs >= since) {
    throw new Error('Cannot verify directory')
  }
}

// pnpm may leave the old target readable after relinking an import.
function packages(directory, key, since) {
  checkDirectory(directory, since)
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    if (item.name.startsWith('.')) {
      continue
    }
    const dir = `${directory}/${item.name}`
    if (item.name.startsWith('@')) {
      packages(dir, key, since)
    } else if (item.isDirectory() || item.isSymbolicLink()) {
      if (fs.lstatSync(dir).ctimeMs >= since) {
        throw new Error('Package changed during build')
      }
      key.update(
        JSON.stringify([dir, fs.realpathSync.native(dir), content(`${dir}/package.json`, since)])
      )
    }
  }
}

function visit(directory, consume, since, sourceKey) {
  checkDirectory(directory, since)
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = `${directory}/${item.name}`
    if (sourceKey && item.name === 'node_modules') {
      packages(file, sourceKey, since)
    } else if (item.isDirectory()) {
      visit(file, consume, since, sourceKey)
    } else if (item.isFile()) {
      consume(file)
    } else {
      throw new Error('Cannot verify a non-regular file')
    }
  }
}

// Vite stays alive after the build. Reuse scratch space across all file checks.
let buffer
function content(file, since) {
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.ctimeMs >= since) {
    throw new Error('Input changed during build')
  }
  buffer ??= Buffer.allocUnsafe(128 * 1024)
  const fd = fs.openSync(file, 'r')
  try {
    const digest = createHash('sha256')
    let read = 0
    while (read < info.size) {
      const n = fs.readSync(fd, buffer)
      if (!n || read + n > info.size) {
        throw new Error('Unexpected file size')
      }
      digest.update(buffer.subarray(0, n))
      read += n
    }
    if (fs.fstatSync(fd).ctimeMs !== info.ctimeMs) {
      throw new Error('File changed while reading')
    }
    return digest.digest('hex')
  } finally {
    fs.closeSync(fd)
  }
}

function fingerprint(entries) {
  return hash('sha256', JSON.stringify(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
}

function sources(since) {
  // Dotenv interpolation can reference arbitrary inherited variables.
  if (
    ['.', 'src/renderer'].some((dir) => fs.readdirSync(dir).some((file) => file.startsWith('.env')))
  ) {
    throw new Error('Local env')
  }
  const key = createHash('sha256').update(
    JSON.stringify([
      process.cwd(),
      process.platform,
      process.arch,
      process.version,
      resolveBuildSourceCommit()
    ])
  )
  const add = (file) => key.update(file).update('\0').update(content(file, since))
  for (const name of INPUTS) {
    add(name)
  }
  // The CLI inherits settings from this small package outside both Vite module graphs.
  const fromCli = createRequire(path.resolve('config/tsconfig.cli.json'))
  const nodeConfig = fromCli.resolve('@electron-toolkit/tsconfig/tsconfig.node.json')
  visit(path.dirname(nodeConfig), add, since)
  packages('node_modules', key, since)
  for (const dir of SOURCE_DIRS) {
    visit(dir, add, since, key)
  }
  return key.digest('hex')
}

function dependencies(files, since) {
  const directories = new Set()
  const entries = files.map((file) => {
    const root = file.indexOf('/node_modules/')
    if (!path.isAbsolute(file) || root === -1 || file.split('/').includes('..')) {
      throw new Error('Unknown dependency')
    }
    let dir = path.posix.dirname(file)
    while (dir.length > root && !directories.has(dir)) {
      directories.add(dir)
      dir = path.posix.dirname(dir)
    }
    return [file, content(file, since)]
  })
  // A bundled import can resolve through a nested node_modules or a sibling in pnpm's store.
  const key = createHash('sha256').update(fingerprint(entries))
  for (const dir of directories) {
    if (dir.endsWith('/node_modules')) {
      packages(dir, key, since)
    } else {
      checkDirectory(dir, since)
      const nested = `${dir}/node_modules`
      if (!directories.has(nested) && fs.lstatSync(nested, { throwIfNoEntry: false })) {
        packages(nested, key, since)
      }
    }
  }
  return key.digest('hex')
}

function outputs(since) {
  const entries = []
  for (const target of ['main', 'preload']) {
    visit(`out/${target}`, (file) => entries.push([file, content(file, since)]), since)
  }
  return fingerprint(entries)
}

function cliOutputs(since) {
  const entries = [['out/package.json', content('out/package.json', since)]]
  for (const dir of ['out/cli', 'out/shared']) {
    visit(dir, (file) => entries.push([file, content(file, since), fs.statSync(file).mode]), since)
  }
  return fingerprint(entries)
}

function verifiedManifest(key, { flags, since, skipCli }) {
  const data = fs.readFileSync(MANIFEST, 'utf8')
  const saved = JSON.parse(data)
  if (
    saved.key === key &&
    saved.flags === flags &&
    (skipCli || cliOutputs(since) === saved.cli) &&
    dependencies(saved.files, since) === saved.deps &&
    outputs(since) === saved.build
  ) {
    return hash('sha256', data)
  }
  return null
}

export function planDevBuild(root, args, env) {
  delete env[RECORD]
  if (
    args.length ||
    process.cwd() !== root ||
    env.ORCA_BACKGROUND_LAUNCH !== '1' ||
    env.ORCA_DEV_BUNDLE_REUSE !== '1' ||
    env.CI ||
    env.ORCA_BUILD_IDENTITY ||
    env.ORCA_ELECTRON_VITE_CLI ||
    env.ORCA_BUILD_OUTPUT_CACHE === '0'
  ) {
    return null
  }

  const since = Date.now() - TIMESTAMP_SLACK_MS
  const flags = fingerprint(
    Object.entries(env).filter(([key]) =>
      /^(ORCA_|ELECTRON_|VITE_|MAIN_VITE_|PRELOAD_VITE_|TSRS_|NODE_OPTIONS$|NODE_ENV$)/.test(key)
    )
  )
  const skipCli = env.ORCA_SKIP_DEV_CLI_PREPARE === '1'
  let key
  try {
    key = sources(since)
    const manifest = verifiedManifest(key, { flags, since, skipCli })
    if (manifest) {
      const expected = { manifest, flags, since, skipCli }
      return { reuse: true, record: () => ({ [RECORD]: JSON.stringify(expected) }) }
    }
  } catch {
    // A missing or unverifiable manifest is a normal cold start.
  }
  if (!key) {
    return null
  }
  return {
    record() {
      try {
        const cli = skipCli ? null : cliOutputs(Infinity)
        return { [RECORD]: JSON.stringify({ key, flags, since, cli }) }
      } catch {
        return {}
      }
    }
  }
}

function publish({ key, flags, since, cli }, modules, entries) {
  if (sources(since) !== key || (cli && cliOutputs(Infinity) !== cli)) {
    return
  }
  const files = []
  for (const id of modules) {
    if (!path.isAbsolute(id)) {
      continue
    }
    const file = id.split('?')[0].replaceAll('\\', '/')
    const relative = path.relative('.', file).split(path.sep).join('/')
    if (file.includes('/node_modules/')) {
      files.push(file)
    } else if (!SOURCE_DIRS.some((dir) => relative.startsWith(`${dir}/`))) {
      return
    }
  }
  const deps = dependencies(files, since)
  const build = fingerprint(entries)
  if (outputs(Infinity) !== build) {
    return
  }

  fs.mkdirSync(path.dirname(MANIFEST), { recursive: true })
  const staging = `${MANIFEST}.${randomUUID()}`
  try {
    fs.writeFileSync(staging, JSON.stringify({ key, flags, files, deps, build, cli }), {
      mode: 0o600
    })
    fs.renameSync(staging, MANIFEST)
  } finally {
    fs.rmSync(staging, { force: true })
  }
}

/** @param {import('electron-vite').UserConfig} config */
export function withDevBundleRecorder(config, env) {
  const value = env[RECORD]
  delete env[RECORD]
  if (!value || !config.main || !config.preload || !config.renderer) {
    return config
  }
  const record = JSON.parse(value)
  if (record.manifest) {
    // Edits and other builds can land while ports and the dev server are being prepared.
    const verify = {
      name: 'orca-dev-bundle-verify',
      configureServer() {
        return () => {
          try {
            if (verifiedManifest(sources(record.since), record) === record.manifest) {
              return
            }
          } catch {
            // A missing or unreadable input also makes the plan stale.
          }
          throw new Error('Dev inputs or outputs changed during startup. Restart the dev command.')
        }
      }
    }
    return {
      ...config,
      renderer: { ...config.renderer, plugins: [config.renderer.plugins, verify] }
    }
  }
  const modules = new Set()
  const entries = []
  const ready = new Set()
  function capture(target) {
    return {
      name: 'orca-dev-bundle-capture',
      buildEnd() {
        for (const id of this.getModuleIds()) {
          modules.add(id)
        }
      },
      writeBundle(_options, bundle) {
        if (this.meta.watchMode) {
          return
        }
        for (const item of Object.values(bundle)) {
          const data = item.type === 'chunk' ? item.code : item.source
          entries.push([`out/${target}/${item.fileName}`, hash('sha256', data)])
        }
        ready.add(target)
      }
    }
  }
  const finish = {
    name: 'orca-dev-bundle-record',
    config() {
      // electron-vite only starts the renderer server after both builds finish successfully.
      if (ready.size === 2) {
        try {
          publish(record, modules, entries)
        } catch {
          // Recording is optional.
        } finally {
          modules.clear()
          entries.length = 0
          ready.clear()
        }
      }
    }
  }
  return {
    ...config,
    main: { ...config.main, plugins: [config.main.plugins, capture('main')] },
    preload: { ...config.preload, plugins: [config.preload.plugins, capture('preload')] },
    renderer: { ...config.renderer, plugins: [finish, config.renderer.plugins] }
  }
}
