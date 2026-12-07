const { spawn, spawnSync } = require('node:child_process')
const {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync
} = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const {
  macCommandPrefixForArch
} = require('./desktop-distribution/runtime-verification/verify-packaged-daemon-entry.cjs')

const COMPILE_CACHE_DIRNAME = 'node-compile-cache'
const GENERATE_COMPILE_CACHE_ENV = 'ORCA_GENERATE_COMPILE_CACHE'
const READY_MARKER = '.ready'
const GENERATION_TIMEOUT_MS = 120_000
const KILL_ESCALATION_MS = 5_000
const WIN_UNLOCK_TIMEOUT_MS = 15_000
const MAX_OUTPUT_CHARS = 32_768
const TAG_PATTERN = /^v\d+\.\d+\.\d+-(arm64|x64)-[0-9a-f]{8}$/
const ENTRY_PATTERN = /^[0-9a-f]{8}$/
// Node writes entries to `<entry>.XXXXXX` (uv_fs_mkstemp) before rename; strip interrupted temps.
const TEMP_ENTRY_PATTERN = /^[0-9a-f]{8}\.[A-Za-z0-9]{6}$/
const SCRUBBED_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  'NODE_COMPILE_CACHE',
  'NODE_COMPILE_CACHE_PORTABLE',
  'NODE_COMPILE_CACHE_READONLY',
  'NODE_DISABLE_COMPILE_CACHE',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XDG_SESSION_TYPE',
  'ELECTRON_OZONE_PLATFORM_HINT',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME'
])

function resolveGenerationCommandPrefix(
  platform,
  arch,
  { hostPlatform = process.platform, hostArch = process.arch, run = spawnSync } = {}
) {
  if (platform !== hostPlatform || (arch !== 'x64' && arch !== 'arm64')) {
    return null
  }
  if (arch === hostArch) {
    return []
  }
  if (platform === 'darwin' && arch === 'x64' && hostArch === 'arm64') {
    return hostArch === process.arch
      ? macCommandPrefixForArch(arch, run)
      : run('/usr/bin/arch', ['-x86_64', '/usr/bin/true'], { timeout: 10_000 }).status === 0
        ? ['/usr/bin/arch', '-x86_64']
        : null
  }
  return null
}

function resolvePackagedExecutablePath({ appOutDir, platform, productFilename, executableName }) {
  if (platform === 'darwin') {
    return join(appOutDir, `${productFilename}.app`, 'Contents', 'MacOS', productFilename)
  }
  if (platform === 'win32') {
    return join(appOutDir, `${executableName || productFilename}.exe`)
  }
  return join(appOutDir, executableName || 'orca-ide')
}

function createGenerationEnv(scratchDir, parentEnv = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(parentEnv)) {
    const upper = key.toUpperCase()
    if (upper.startsWith('ORCA_') || SCRUBBED_ENV_KEYS.has(upper)) {
      continue
    }
    env[key] = value
  }
  const homeDir = join(scratchDir, 'home')
  mkdirSync(homeDir, { recursive: true })
  env.HOME = homeDir
  env.USERPROFILE = homeDir
  env.XDG_CONFIG_HOME = join(homeDir, '.config')
  env.XDG_CACHE_HOME = join(homeDir, '.cache')
  env.XDG_DATA_HOME = join(homeDir, '.local', 'share')
  env.XDG_STATE_HOME = join(homeDir, '.local', 'state')
  env.APPDATA = join(homeDir, 'AppData', 'Roaming')
  env.LOCALAPPDATA = join(homeDir, 'AppData', 'Local')
  env[GENERATE_COMPILE_CACHE_ENV] = '1'
  env.ORCA_BACKGROUND_LAUNCH = '1'
  env.ORCA_DISABLE_MACOS_LOGIN_SHELL = '1'
  return env
}

function setTreeWritable(rootDir, writable) {
  if (!existsSync(rootDir)) {
    return
  }
  const walk = (target) => {
    const stats = lstatSync(target)
    if (stats.isSymbolicLink()) {
      return
    }
    if (stats.isDirectory()) {
      if (writable) {
        chmodSync(target, 0o755)
      }
      for (const entry of readdirSync(target)) {
        walk(join(target, entry))
      }
      if (!writable) {
        // Explicit 0o555/0o444 so root-owned deb/rpm installs stay world-readable while denying writes.
        chmodSync(target, 0o555)
      }
      return
    }
    chmodSync(target, writable ? 0o644 : 0o444)
  }
  walk(rootDir)
}

function removeCompileCacheDir(cacheDir) {
  if (!existsSync(cacheDir)) {
    return
  }
  if (process.platform !== 'win32') {
    setTreeWritable(cacheDir, true)
  }
  rmSync(cacheDir, { recursive: true, force: true })
}

function clearStaleCompileCacheForPack(context) {
  if (!context?.appOutDir || !context?.electronPlatformName) {
    return
  }
  const resourcesDir =
    context.electronPlatformName === 'darwin'
      ? context.packager?.appInfo?.productFilename
        ? join(
            context.appOutDir,
            `${context.packager.appInfo.productFilename}.app`,
            'Contents',
            'Resources'
          )
        : null
      : join(context.appOutDir, 'resources')
  if (resourcesDir) {
    removeCompileCacheDir(join(resourcesDir, COMPILE_CACHE_DIRNAME))
  }
}

// Wait for exiting Chromium child processes to release Orca.exe on Windows before resEdit rewrites PE resources.
async function waitForExecutableWritable(executablePath, timeoutMs = WIN_UNLOCK_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs
  while (true) {
    let fd
    try {
      fd = openSync(executablePath, 'r+')
      closeSync(fd)
      return
    } catch (error) {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch {
          // Ignore close error after open failure.
        }
      }
      if ((error?.code !== 'EBUSY' && error?.code !== 'EACCES') || Date.now() >= deadline) {
        throw error
      }
      await delay(100)
    }
  }
}

function killSpawnedProcess(child, signal, detached) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }
  if (detached && typeof child.pid === 'number') {
    try {
      process.kill(-child.pid, signal)
      return
    } catch {
      // Process group may already have exited; fall back to direct child signal.
    }
  }
  try {
    child.kill(signal)
  } catch {
    // Already exited.
  }
}

function runGenerationProcess(command, args, env, { cacheDir, timeoutMs = GENERATION_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const detached = process.platform !== 'win32'
    const child = spawn(command, args, { env, detached, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let didTimeOut = false
    let settled = false
    let killTimer = null

    const onParentExit = () => killSpawnedProcess(child, 'SIGKILL', detached)
    process.once('exit', onParentExit)

    const finish = (err) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
      process.removeListener('exit', onParentExit)
      if (err) {
        reject(err)
      } else {
        resolve()
      }
    }

    const timeout = setTimeout(() => {
      didTimeOut = true
      killSpawnedProcess(child, 'SIGTERM', detached)
      killTimer = setTimeout(
        () => killSpawnedProcess(child, 'SIGKILL', detached),
        KILL_ESCALATION_MS
      )
      killTimer.unref()
    }, timeoutMs)

    const append = (chunk) => {
      output += chunk
      if (output.length > MAX_OUTPUT_CHARS) {
        output = output.slice(-MAX_OUTPUT_CHARS)
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.once('error', (error) => finish(error))
    child.once('close', (code, signal) => {
      if (didTimeOut) {
        const readyExists = existsSync(join(cacheDir, READY_MARKER))
        finish(
          new Error(
            `[generate-node-compile-cache] generation timed out after ${timeoutMs}ms ` +
              `(ready=${readyExists}).\n${output}`
          )
        )
        return
      }
      if (code !== 0 || signal !== null) {
        finish(
          new Error(
            `[generate-node-compile-cache] generation exited with code ${String(code)} ` +
              `and signal ${signal ?? 'none'}.\n${output}`
          )
        )
        return
      }
      finish(null)
    })
  })
}

function validateAndLockCompileCache(cacheDir, { platform, arch }) {
  if (!existsSync(cacheDir)) {
    throw new Error(`[generate-node-compile-cache] missing cache directory: ${cacheDir}`)
  }
  const entries = readdirSync(cacheDir, { withFileTypes: true })
  if (!entries.some((entry) => entry.isFile() && entry.name === READY_MARKER)) {
    throw new Error(`[generate-node-compile-cache] missing ${READY_MARKER} marker in ${cacheDir}`)
  }
  const tagDirs = entries.filter(
    (entry) => entry.isDirectory() && TAG_PATTERN.exec(entry.name)?.[1] === arch
  )
  if (tagDirs.length !== 1) {
    throw new Error(
      `[generate-node-compile-cache] expected 1 ${arch} version-tag directory in ${cacheDir}, found ${tagDirs.length}`
    )
  }
  const tagName = tagDirs[0].name
  const unexpectedRoot = entries.filter(
    (entry) => entry.name !== READY_MARKER && entry.name !== tagName
  )
  if (unexpectedRoot.length > 0) {
    throw new Error(
      `[generate-node-compile-cache] unexpected entries in ${cacheDir}: ${unexpectedRoot.map((entry) => entry.name).join(', ')}`
    )
  }

  const tagDir = join(cacheDir, tagName)
  const allEntries = readdirSync(tagDir, { withFileTypes: true })
  const tempEntries = allEntries.filter(
    (entry) => entry.isFile() && TEMP_ENTRY_PATTERN.test(entry.name)
  )
  for (const entry of tempEntries) {
    rmSync(join(tagDir, entry.name), { force: true })
  }
  if (tempEntries.length > 0) {
    console.log(
      `[generate-node-compile-cache] removed ${tempEntries.length} interrupted temp file(s) in ${tagDir}`
    )
  }

  const remaining = allEntries.filter((entry) => !tempEntries.includes(entry))
  const unexpectedEntries = remaining.filter(
    (entry) => !entry.isFile() || !ENTRY_PATTERN.test(entry.name)
  )
  if (unexpectedEntries.length > 0) {
    throw new Error(
      `[generate-node-compile-cache] unexpected cache entries in ${tagDir}: ${unexpectedEntries.map((entry) => entry.name).join(', ')}`
    )
  }
  if (remaining.length === 0) {
    throw new Error(`[generate-node-compile-cache] produced 0 cache entries in ${tagDir}`)
  }

  rmSync(join(cacheDir, READY_MARKER), { force: true })
  if (platform !== 'win32') {
    setTreeWritable(cacheDir, false)
  }
  return { tagDirName: tagName, entryCount: remaining.length }
}

async function generateNodeCompileCache({
  appOutDir,
  resourcesDir,
  platform,
  arch,
  productFilename,
  executableName,
  timeoutMs = GENERATION_TIMEOUT_MS
}) {
  const cacheDir = join(resourcesDir, COMPILE_CACHE_DIRNAME)
  const prefix = resolveGenerationCommandPrefix(platform, arch)
  if (!prefix) {
    removeCompileCacheDir(cacheDir)
    console.log(
      `[generate-node-compile-cache] skipped non-runnable target ${platform}/${arch} on host ${process.platform}/${process.arch}`
    )
    return { skipped: true }
  }

  const executablePath = resolvePackagedExecutablePath({
    appOutDir,
    platform,
    productFilename,
    executableName
  })
  if (!existsSync(executablePath)) {
    throw new Error(`[generate-node-compile-cache] missing packaged executable: ${executablePath}`)
  }

  removeCompileCacheDir(cacheDir)
  const scratchDir = mkdtempSync(join(tmpdir(), 'orca-compile-cache-'))
  const userDataDir = join(scratchDir, 'user-data')
  mkdirSync(userDataDir, { recursive: true })
  const env = createGenerationEnv(scratchDir)
  const baseArgs = [
    `--user-data-dir=${userDataDir}`,
    '--password-store=basic',
    '--use-mock-keychain'
  ]

  try {
    const deadline = Date.now() + timeoutMs
    if (platform === 'linux') {
      try {
        await runGenerationProcess(
          executablePath,
          [...baseArgs, '--ozone-platform=headless', '--no-sandbox'],
          env,
          { cacheDir, timeoutMs }
        )
      } catch (headlessError) {
        const remainingMs = deadline - Date.now()
        if (
          remainingMs < 1_000 ||
          spawnSync('which', ['xvfb-run'], { stdio: 'ignore', timeout: 5_000 }).status !== 0
        ) {
          throw headlessError
        }
        console.log(
          `[generate-node-compile-cache] headless ozone failed; retrying under xvfb-run (${headlessError.message.split('\n')[0]})`
        )
        removeCompileCacheDir(cacheDir)
        await runGenerationProcess(
          'xvfb-run',
          ['-a', '--', executablePath, ...baseArgs, '--no-sandbox'],
          env,
          { cacheDir, timeoutMs: remainingMs }
        )
      }
    } else {
      const command = prefix.length > 0 ? prefix[0] : executablePath
      const args = [...prefix.slice(1), ...(prefix.length > 0 ? [executablePath] : []), ...baseArgs]
      await runGenerationProcess(command, args, env, { cacheDir, timeoutMs })
      if (platform === 'win32') {
        await waitForExecutableWritable(executablePath)
      }
    }

    const result = validateAndLockCompileCache(cacheDir, { platform, arch })
    console.log(
      `[generate-node-compile-cache] OK — generated ${result.entryCount} entries in ${cacheDir} (${result.tagDirName})`
    )
    return { skipped: false, ...result }
  } catch (error) {
    removeCompileCacheDir(cacheDir)
    throw error
  } finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

module.exports = {
  clearStaleCompileCacheForPack,
  createGenerationEnv,
  generateNodeCompileCache,
  resolveGenerationCommandPrefix,
  resolvePackagedExecutablePath,
  validateAndLockCompileCache
}
