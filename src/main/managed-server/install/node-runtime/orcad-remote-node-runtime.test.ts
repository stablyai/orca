import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runProcessSync } from '@orca/process-host'
import { NODE_RUNTIME_ASSETS, type ServerTarget } from '#shared/node-runtime/node-runtime-pin'
import {
  installNodeRuntimeFromHostArchiveCommand,
  nodeRuntimeStoreDir,
  probeRemoteNodeRuntimeCommand,
  promoteRemoteNodeRuntimeCommand,
  recheckAndPromoteRemoteNodeRuntimeCommand,
  remoteNodeRuntimeDir
} from './orcad-remote-node-runtime'
import {
  REMOTE_NODE_RUNTIME_MISSING,
  REMOTE_NODE_RUNTIME_READY,
  REMOTE_NODE_RUNTIME_SELFTEST_FAILED
} from './orcad-remote-node-runtime-report'
import { getRemoteHostPlatform } from '../../../ssh/remote-host/ssh-remote-platform'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function sh(command: string, ...args: string[]): string {
  const result = runProcessSync({
    program: '/bin/sh',
    args: ['-c', command, '--', ...args],
    timeoutMs: 60_000
  })
  if (result.code !== 0) {
    throw new Error(`exit ${result.code}: ${result.stdout}${result.stderr}`)
  }
  return result.stdout.trim()
}

function hostTarget(): ServerTarget | null {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64'
  }
  return null
}

const target = hostTarget()
const archive = target
  ? [process.env.ORCA_NODE_RUNTIME_CACHE_DIR, resolve('out/node-runtime-cache')]
      .filter((dir): dir is string => !!dir)
      .map((dir) => join(dir, NODE_RUNTIME_ASSETS[target].archive))
      .find((path) => existsSync(path))
  : undefined

describe.skipIf(process.platform === 'win32')('remote pinned-Node runtime store', () => {
  it.skipIf(!archive)(
    'extracts, verifies, self-tests and publishes the official archive on the host',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orcad-runtime-store-'))
      directories.push(root)
      const host = getRemoteHostPlatform(target === 'darwin-arm64' ? 'darwin-arm64' : 'darwin-x64')
      const slotDir = join(root, 'orcad-0.1.0+bbbbbbbbbbbb')
      const runtimeDir = remoteNodeRuntimeDir(host, slotDir, target!)
      const probe = probeRemoteNodeRuntimeCommand(host, runtimeDir, target!)
      expect(sh(probe)).toBe(REMOTE_NODE_RUNTIME_MISSING)

      const stageDir = join(root, 'runtimes', '.stage-test')
      mkdirSync(stageDir, { recursive: true })
      const archiveName = NODE_RUNTIME_ASSETS[target!].archive
      copyFileSync(archive!, join(stageDir, archiveName))
      const promote = promoteRemoteNodeRuntimeCommand(host, {
        stageDir,
        archive: archiveName,
        runtimeDir,
        target: target!,
        token: 'test'
      })
      expect(sh(promote).split('\n').at(-1)).toBe(REMOTE_NODE_RUNTIME_READY)
      expect(sh(probe)).toBe(REMOTE_NODE_RUNTIME_READY)
      expect(sh(promote).split('\n').at(-1)).toBe(REMOTE_NODE_RUNTIME_READY)
      expect(sh(probe)).toBe(REMOTE_NODE_RUNTIME_READY)
    },
    60_000
  )

  it('removes its stage and publishes nothing when a host-readable archive fails verification', () => {
    const root = mkdtempSync(join(tmpdir(), 'orcad-runtime-store-'))
    directories.push(root)
    const host = getRemoteHostPlatform('linux-x64')
    const runtimeDir = nodeRuntimeStoreDir(host, root, 'linux-x64-glibc')
    const source = join(root, 'not-node.tar.gz')
    writeFileSync(source, 'not an archive')
    const install = installNodeRuntimeFromHostArchiveCommand(host, {
      runtimeDir,
      archive: 'node.tar.gz',
      target: 'linux-x64-glibc',
      token: 'test'
    })
    expect(() => sh(install, source)).toThrow('ORCA_NODE_RUNTIME_EXTRACT_FAILED')
    expect(readdirSync(join(root, 'runtimes'))).toEqual([])
  })

  it.skipIf(!archive)(
    'installs from a host-readable archive into the store the probe accepts',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orcad-runtime-store-'))
      directories.push(root)
      const host = getRemoteHostPlatform(target === 'darwin-arm64' ? 'darwin-arm64' : 'darwin-x64')
      const runtimeDir = nodeRuntimeStoreDir(host, root, target!)
      const install = installNodeRuntimeFromHostArchiveCommand(host, {
        runtimeDir,
        archive: NODE_RUNTIME_ASSETS[target!].archive,
        target: target!,
        token: 'test'
      })
      expect(sh(install, archive!).split('\n').at(-1)).toBe(REMOTE_NODE_RUNTIME_READY)
      expect(sh(probeRemoteNodeRuntimeCommand(host, runtimeDir, target!))).toBe(
        REMOTE_NODE_RUNTIME_READY
      )
      expect(readdirSync(join(root, 'runtimes'))).toEqual([
        `node-${NODE_RUNTIME_ASSETS[target!].executableSha256}`
      ])
    },
    60_000
  )

  it('refuses a staged executable that prints the expected version and exits unsuccessfully', () => {
    const host = getRemoteHostPlatform('linux-x64')
    const directory = mkdtempSync(join(tmpdir(), 'orcad-runtime-exit-'))
    directories.push(directory)
    const stageDir = join(directory, 'stage')
    const runtimeDir = join(directory, 'runtime')
    const bundledExecutablePath = join(directory, 'bundled-node')
    const contents = '#!/bin/sh\nprintf "v24.0.0\\n"\nexit 17\n'
    mkdirSync(stageDir)
    writeFileSync(bundledExecutablePath, contents, { mode: 0o755 })
    const output = sh(
      promoteRemoteNodeRuntimeCommand(host, {
        stageDir,
        runtimeDir,
        bundledExecutablePath,
        archive: '',
        target: 'linux-x64-glibc',
        token: 'tok',
        expectedExecutableSha256: createHash('sha256').update(contents).digest('hex'),
        expectedNodeVersion: '24.0.0'
      })
    )
    expect(output).toContain(REMOTE_NODE_RUNTIME_SELFTEST_FAILED)
    expect(existsSync(runtimeDir)).toBe(false)
  })

  it('installs for a repair only where no program is, whatever the one there holds', () => {
    const host = getRemoteHostPlatform('linux-x64')
    const directory = mkdtempSync(join(tmpdir(), 'orcad-runtime-kept-'))
    directories.push(directory)
    const stageDir = join(directory, 'stage')
    const program = join(directory, 'runtime', 'bin', 'node')
    const bundledExecutablePath = join(directory, 'bundled-node')
    const contents = '#!/bin/sh\necho v24.0.0\n'
    mkdirSync(stageDir)
    writeFileSync(bundledExecutablePath, contents, { mode: 0o755 })
    const install = recheckAndPromoteRemoteNodeRuntimeCommand(host, {
      stageDir,
      runtimeDir: join(directory, 'runtime'),
      bundledExecutablePath,
      archive: '',
      target: 'linux-x64-glibc',
      token: 'tok',
      expectedExecutableSha256: createHash('sha256').update(contents).digest('hex'),
      expectedNodeVersion: '24.0.0',
      keepPresent: true
    })
    expect(sh(install)).toBe(REMOTE_NODE_RUNTIME_READY)
    expect(readFileSync(program, 'utf8')).toBe(contents)

    writeFileSync(program, 'other bytes')
    expect(() => sh(install)).toThrow('ORCA_NODE_RUNTIME_KEPT')
    expect(readFileSync(program, 'utf8')).toBe('other bytes')

    rmSync(program)
    symlinkSync('nowhere', program)
    expect(() => sh(install)).toThrow('ORCA_NODE_RUNTIME_KEPT')
    expect(readlinkSync(program)).toBe('nowhere')
  })
})
