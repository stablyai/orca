import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  generateNodeCompileCache,
  resolveGenerationCommandPrefix,
  validateAndLockCompileCache
} = require('./generate-node-compile-cache.cjs')

const tempRoots = []

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForFile(filePath, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const text = readFileSync(filePath, 'utf8').trim()
      if (text) {
        return text
      }
    }
    await delay(25)
  }
  throw new Error(`Timed out waiting for ${filePath}`)
}

async function waitForPidExit(pid, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true
    }
    await delay(25)
  }
  return !isPidAlive(pid)
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('generate-node-compile-cache', () => {
  it('generates native darwin caches and uses Rosetta for x64 when available', () => {
    expect(
      resolveGenerationCommandPrefix('darwin', 'arm64', {
        hostPlatform: 'darwin',
        hostArch: 'arm64'
      })
    ).toEqual([])
    expect(
      resolveGenerationCommandPrefix('darwin', 'x64', {
        hostPlatform: 'darwin',
        hostArch: 'arm64',
        hasRosetta: () => true
      })
    ).toEqual(['/usr/bin/arch', '-x86_64'])
    expect(
      resolveGenerationCommandPrefix('darwin', 'x64', {
        hostPlatform: 'darwin',
        hostArch: 'arm64',
        hasRosetta: () => false
      })
    ).toBeNull()
    expect(
      resolveGenerationCommandPrefix('linux', 'x64', { hostPlatform: 'linux', hostArch: 'x64' })
    ).toEqual([])
    expect(
      resolveGenerationCommandPrefix('win32', 'x64', { hostPlatform: 'win32', hostArch: 'x64' })
    ).toEqual([])
    expect(
      resolveGenerationCommandPrefix('linux', 'arm64', { hostPlatform: 'linux', hostArch: 'x64' })
    ).toBeNull()
  })

<<<<<<< HEAD
    const root = makeTempDir('topo-cache-darwin-')
    const resourcesDir = join(root, 'Topo.app', 'Contents', 'Resources')
=======
  it('removes a stale cache when the target cannot be run on the build host', async () => {
    const root = makeTempDir('orca-cache-darwin-')
    const resourcesDir = join(root, 'Orca.app', 'Contents', 'Resources')
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    const staleTag = join(resourcesDir, 'node-compile-cache', 'v24.23.0-arm64-540de6a9')
    mkdirSync(staleTag, { recursive: true })
    writeFileSync(join(staleTag, 'deadbeef'), 'stale')

    const result = await generateNodeCompileCache({
      appOutDir: root,
      resourcesDir,
      platform: 'darwin',
<<<<<<< HEAD
      arch: 'arm64',
      productFilename: 'Topo'
=======
      arch: 'universal',
      productFilename: 'Orca'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    })

    expect(result).toEqual({ skipped: true })
    expect(existsSync(join(resourcesDir, 'node-compile-cache'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'normalizes Linux cache entries to 0755/0644 so non-root fpm succeeds and root-owned deb/rpm caches are world-readable',
    () => {
      const root = makeTempDir('topo-cache-linux-modes-')
      const cacheDir = join(root, 'node-compile-cache')
      const tagDir = join(cacheDir, 'v24.23.0-x64-540de6a9')
      const entryFile = join(tagDir, 'deadbeef')
      const tempFile = join(tagDir, 'deadbeef.Ab12Cd')
      mkdirSync(tagDir, { recursive: true })
      writeFileSync(join(cacheDir, '.ready'), '')
      writeFileSync(entryFile, 'bytecode')
      writeFileSync(tempFile, 'interrupted')
      chmodSync(entryFile, 0o600)

      const result = validateAndLockCompileCache(cacheDir, { platform: 'linux', arch: 'x64' })
      expect(result).toEqual({ tagDirName: 'v24.23.0-x64-540de6a9', entryCount: 1 })
      expect(existsSync(join(cacheDir, '.ready'))).toBe(false)
      expect(existsSync(tempFile)).toBe(false)
      expect(lstatSync(cacheDir).mode & 0o777).toBe(0o755)
      expect(lstatSync(tagDir).mode & 0o777).toBe(0o755)
      expect(lstatSync(entryFile).mode & 0o777).toBe(0o644)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'escalates SIGKILL to process group and settles when leader exits on SIGTERM while grandchild holds stdout',
    async () => {
      const root = makeTempDir('topo-cache-grandchild-')
      const resourcesDir = join(root, 'resources')
      mkdirSync(resourcesDir, { recursive: true })
      const grandchildPidFile = join(root, 'grandchild.pid')
      const exePath = join(root, 'topo-ide')
      const cacheDir = join(resourcesDir, 'node-compile-cache')

      // Leader spawns a grandchild that ignores SIGTERM and inherits stdout, then exits cleanly on SIGTERM.
      writeFileSync(
        exePath,
        `#!${process.execPath}
const { spawn } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
mkdirSync(${JSON.stringify(cacheDir)}, { recursive: true })
const gc = spawn(process.execPath, ['-e', ${JSON.stringify(
          `const fs = require('node:fs');
process.on('SIGTERM', () => {});
fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(process.pid));
setInterval(() => {}, 1000);`
        )}], { stdio: ['ignore', 'inherit', 'inherit'] })
process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1000)
`,
        { mode: 0o755 }
      )

      const beforeSigterm = process.listenerCount('SIGTERM')
      const beforeExit = process.listenerCount('exit')

      await expect(
        generateNodeCompileCache({
          appOutDir: root,
          resourcesDir,
          platform: 'linux',
          arch: process.arch,
          productFilename: 'Topo',
          executableName: 'topo-ide',
          timeoutMs: 1_200,
          killEscalationMs: 250
        })
      ).rejects.toThrow(/timed out/)

      const grandchildPid = Number(await waitForFile(grandchildPidFile, 2_000))
      expect(await waitForPidExit(grandchildPid, 3_000)).toBe(true)
      expect(existsSync(cacheDir)).toBe(false)
      expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm)
      expect(process.listenerCount('exit')).toBe(beforeExit)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'terminates a closed-stdio grandchild that ignores SIGTERM when the leader exits on timeout',
    async () => {
      const root = makeTempDir('topo-cache-closed-stdio-gc-')
      const resourcesDir = join(root, 'resources')
      mkdirSync(resourcesDir, { recursive: true })
      const grandchildPidFile = join(root, 'grandchild.pid')
      const exePath = join(root, 'topo-ide')

      writeFileSync(
        exePath,
        `#!${process.execPath}
const { spawn } = require('node:child_process')
const gc = spawn(process.execPath, ['-e', ${JSON.stringify(
          `const fs = require('node:fs');
process.on('SIGTERM', () => {});
fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(process.pid));
setInterval(() => {}, 1000);`
        )}], { stdio: 'ignore' })
process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1000)
`,
        { mode: 0o755 }
      )

      await expect(
        generateNodeCompileCache({
          appOutDir: root,
          resourcesDir,
          platform: 'linux',
          arch: process.arch,
          productFilename: 'Topo',
          executableName: 'topo-ide',
          timeoutMs: 1_200,
          killEscalationMs: 250
        })
      ).rejects.toThrow(/timed out/)

      const grandchildPid = Number(await waitForFile(grandchildPidFile, 2_000))
      expect(await waitForPidExit(grandchildPid, 3_000)).toBe(true)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'kills detached generator and removes partial cache when the parent build process receives SIGTERM',
    async () => {
      const root = makeTempDir('topo-cache-parent-sigterm-')
      const resourcesDir = join(root, 'resources')
      mkdirSync(resourcesDir, { recursive: true })
      const childPidFile = join(root, 'child.pid')
      const exePath = join(root, 'topo-ide')
      const cacheDir = join(resourcesDir, 'node-compile-cache')

      writeFileSync(
        exePath,
        `#!${process.execPath}
const { mkdirSync, writeFileSync } = require('node:fs')
mkdirSync(${JSON.stringify(cacheDir)}, { recursive: true })
writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid))
setInterval(() => {}, 1000)
`,
        { mode: 0o755 }
      )

      const helperModule = join(import.meta.dirname, 'generate-node-compile-cache.cjs')
      const parent = spawn(
        process.execPath,
        [
          '-e',
          `const { generateNodeCompileCache } = require(${JSON.stringify(helperModule)});
generateNodeCompileCache({
  appOutDir: ${JSON.stringify(root)},
  resourcesDir: ${JSON.stringify(resourcesDir)},
  platform: 'linux',
  arch: process.arch,
  productFilename: 'Topo',
  executableName: 'topo-ide',
  timeoutMs: 30000
}).catch(() => process.exit(1))`
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      )

      const childPid = Number(await waitForFile(childPidFile, 5_000))
      expect(isPidAlive(childPid)).toBe(true)
      parent.kill('SIGTERM')

      const parentExit = await new Promise((resolve) =>
        parent.once('exit', (code, signal) => resolve({ code, signal }))
      )
      expect(parentExit.signal === 'SIGTERM' || parentExit.code === 143).toBe(true)
      expect(await waitForPidExit(childPid, 3_000)).toBe(true)
      expect(existsSync(cacheDir)).toBe(false)
    }
  )
})
