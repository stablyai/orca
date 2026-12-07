import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  linkSync,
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
import {
  copyPrivateTree,
  makeDirectoriesWritable,
  shareTree
} from './artifact-storage/reflink-copy/space-sharing-copy.mjs'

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
      if (process.platform !== 'win32') {
        try {
          makeDirectoriesWritable(dir)
        } catch {
          // Best-effort restore for cleanup.
        }
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('generate-node-compile-cache', () => {
  it('skips darwin packages, leaves no node-compile-cache dir, and never chmods darwin to 0555', async () => {
    expect(
      resolveGenerationCommandPrefix('darwin', 'arm64', {
        hostPlatform: 'darwin',
        hostArch: 'arm64'
      })
    ).toBeNull()
    expect(
      resolveGenerationCommandPrefix('darwin', 'x64', {
        hostPlatform: 'darwin',
        hostArch: 'arm64'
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

    const root = makeTempDir('orca-cache-darwin-')
    const resourcesDir = join(root, 'Orca.app', 'Contents', 'Resources')
    const staleTag = join(resourcesDir, 'node-compile-cache', 'v24.23.0-arm64-540de6a9')
    mkdirSync(staleTag, { recursive: true })
    writeFileSync(join(staleTag, 'deadbeef'), 'stale')

    const result = await generateNodeCompileCache({
      appOutDir: root,
      resourcesDir,
      platform: 'darwin',
      arch: 'arm64',
      productFilename: 'Orca'
    })

    expect(result).toEqual({ skipped: true })
    expect(existsSync(join(resourcesDir, 'node-compile-cache'))).toBe(false)

    // Guard against darwin chmod even if validateAndLockCompileCache is invoked directly.
    const darwinCache = join(root, 'darwin-validate-check')
    const tagDir = join(darwinCache, 'v24.23.0-arm64-540de6a9')
    mkdirSync(tagDir, { recursive: true })
    writeFileSync(join(darwinCache, '.ready'), '')
    writeFileSync(join(tagDir, 'deadbeef'), 'entry')
    validateAndLockCompileCache(darwinCache, { platform: 'darwin', arch: 'arm64' })
    if (process.platform !== 'win32') {
      expect(lstatSync(darwinCache).mode & 0o200).toBe(0o200)
      expect(lstatSync(tagDir).mode & 0o200).toBe(0o200)
    }
  })

  it('recovers copyPrivateTree when a failing reflink leaves a partial 0555 cache directory', () => {
    const root = makeTempDir('orca-reflink-recovery-')
    const src = join(root, 'src')
    const dst = join(root, 'dst')
    const srcTag = join(src, 'resources', 'node-compile-cache', 'v24.23.0-x64-540de6a9')
    mkdirSync(srcTag, { recursive: true })
    writeFileSync(join(srcTag, 'deadbeef'), 'compiled-bytes')

    const result = copyPrivateTree(src, dst, {
      platform: 'linux',
      unprotect: () => {},
      reflink: (_sourcePath, destinationPath) => {
        const partialTag = join(
          destinationPath,
          'resources',
          'node-compile-cache',
          'v24.23.0-x64-540de6a9'
        )
        mkdirSync(partialTag, { recursive: true })
        const partialFile = join(partialTag, 'deadbeef')
        writeFileSync(partialFile, 'partial')
        if (process.platform !== 'win32') {
          chmodSync(partialFile, 0o444)
          chmodSync(partialTag, 0o555)
          chmodSync(join(destinationPath, 'resources', 'node-compile-cache'), 0o555)
        }
        throw new Error('simulated mid-copy ENOSPC/EXDEV')
      }
    })

    expect(result.mechanism).toBeNull()
    expect(result.copyError).toBeInstanceOf(Error)
    expect(
      readFileSync(
        join(dst, 'resources', 'node-compile-cache', 'v24.23.0-x64-540de6a9', 'deadbeef'),
        'utf8'
      )
    ).toBe('compiled-bytes')
  })

  it.skipIf(process.platform === 'win32')(
    'preserves 0444 source file permissions when failed hardlink cleanup removes a partial 0555 dir',
    () => {
      const root = makeTempDir('orca-hardlink-cleanup-')
      const src = join(root, 'src')
      const dst = join(root, 'dst')
      const srcTag = join(src, 'resources', 'node-compile-cache', 'v24.23.0-x64-540de6a9')
      const srcFile = join(srcTag, 'deadbeef')
      mkdirSync(srcTag, { recursive: true })
      writeFileSync(srcFile, 'readonly-source')
      chmodSync(srcFile, 0o444)

      expect(() =>
        shareTree(src, dst, {
          platform: 'linux',
          reflink: () => {
            throw new Error('no reflink')
          },
          hardlink: (_sourcePath, destinationPath) => {
            const dstTag = join(
              destinationPath,
              'resources',
              'node-compile-cache',
              'v24.23.0-x64-540de6a9'
            )
            mkdirSync(dstTag, { recursive: true })
            linkSync(srcFile, join(dstTag, 'deadbeef'))
            chmodSync(dstTag, 0o555)
            chmodSync(join(destinationPath, 'resources', 'node-compile-cache'), 0o555)
            throw new Error('simulated mid-hardlink failure')
          }
        })
      ).toThrow(/Could not share storage/)

      expect(existsSync(dst)).toBe(false)
      expect(lstatSync(srcFile).mode & 0o777).toBe(0o444)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'terminates a closed-stdio grandchild that ignores SIGTERM when the leader exits on timeout',
    async () => {
      const root = makeTempDir('orca-cache-closed-stdio-gc-')
      const resourcesDir = join(root, 'resources')
      mkdirSync(resourcesDir, { recursive: true })
      const grandchildPidFile = join(root, 'grandchild.pid')
      const exePath = join(root, 'orca-ide')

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
          productFilename: 'Orca',
          executableName: 'orca-ide',
          timeoutMs: 1_200,
          killEscalationMs: 250
        })
      ).rejects.toThrow(/timed out/)

      const grandchildPid = Number(await waitForFile(grandchildPidFile, 2_000))
      expect(await waitForPidExit(grandchildPid, 3_000)).toBe(true)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'escalates SIGKILL to process group and settles when leader exits on SIGTERM while grandchild holds stdout',
    async () => {
      const root = makeTempDir('orca-cache-grandchild-')
      const resourcesDir = join(root, 'resources')
      mkdirSync(resourcesDir, { recursive: true })
      const grandchildPidFile = join(root, 'grandchild.pid')
      const exePath = join(root, 'orca-ide')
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
          productFilename: 'Orca',
          executableName: 'orca-ide',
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
    'kills detached generator and removes partial cache when the parent build process receives SIGTERM',
    async () => {
      const root = makeTempDir('orca-cache-parent-sigterm-')
      const resourcesDir = join(root, 'resources')
      mkdirSync(resourcesDir, { recursive: true })
      const childPidFile = join(root, 'child.pid')
      const exePath = join(root, 'orca-ide')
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
  productFilename: 'Orca',
  executableName: 'orca-ide',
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
