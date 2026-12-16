import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { checkNativeBuildDirArtifacts } from '../../native-build/node-addons/shared-native-build.mjs'
import { windowsProcessTreeAddonPath } from '../../native-build/windows/windows-process-tree-gyp-rebuild.mjs'
import { stageOrcadWindowsProcessTree } from './orcad-windows-process-tree.mjs'

const roots = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

const WALK_COMPLETION = 'windows process walk stopped before the end of the list'
const SNAPSHOT_CREATION_TIMES = 'NtQuerySystemInformation'
const SNAPSHOT_GETTER = 'getSnapshotProcessCreationTime'
const DUPLEX_STDIN = 'supportsDuplexStdin'

/** A PE image carrying the strings the patched addon's checks look for, minus `omit`. */
function fakeAddon(path, omit, machine = 0x8664) {
  const header = Buffer.alloc(0x48)
  header.write('MZ', 0, 'latin1')
  header.writeUInt32LE(0x40, 0x3c)
  header.write('PE\0\0', 0x40, 'latin1')
  header.writeUInt16LE(machine, 0x44)
  const strings = [
    'spawnOutsideJob',
    'createKillOnCloseJob',
    'releaseJob',
    'spawnSuspendedInJob',
    WALK_COMPLETION,
    SNAPSHOT_CREATION_TIMES,
    SNAPSHOT_GETTER,
    DUPLEX_STDIN
  ].filter((text) => text !== omit)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.concat([header, Buffer.from(strings.join('\0'), 'latin1')]))
}

// Both sources staging can pick: the relay build output, or the package's own build on a matching host.
const branches = [
  {
    name: 'relay build output',
    host: { platform: 'linux', arch: 'x64' },
    addon: (root) =>
      join(root, '.build', 'windows-process-tree', 'x64', 'windows-process-tree.node')
  },
  {
    name: 'host package build',
    host: { platform: 'win32', arch: 'x64' },
    addon: (root) =>
      join(
        root,
        'node_modules',
        '@vscode',
        'windows-process-tree',
        'build',
        'Release',
        'windows_process_tree.node'
      )
  }
]

function stageFrom(branch, omit) {
  const root = mkdtempSync(join(tmpdir(), 'orcad-process-tree-'))
  roots.push(root)
  const out = join(root, 'out')
  mkdirSync(out)
  fakeAddon(branch.addon(root), omit)
  return {
    stage: () => stageOrcadWindowsProcessTree(root, out, 'win32-x64', branch.host),
    staged: join(out, 'windows-process-tree.node'),
    source: branch.addon(root)
  }
}

// PR #54295: an addon built before the walk-completion patch returns partial process lists as complete.
it.each(branches)('refuses to stage a $name built before the walk-completion patch', (branch) => {
  const { stage, staged } = stageFrom(branch, WALK_COMPLETION)
  expect(stage).toThrow(/partial process list/)
  expect(existsSync(staged)).toBe(false)
})

// #57697: one that opens each process for its creation time leaves other accounts' processes without one.
it.each(branches)('refuses to stage a $name built before snapshot creation times', (branch) => {
  const { stage, staged } = stageFrom(branch, SNAPSHOT_CREATION_TIMES)
  expect(stage).toThrow(/snapshot creation-time patch/)
  expect(existsSync(staged)).toBe(false)
})

// #61561: orcad's profile-state admission reads it for owner PIDs another account holds.
it.each(branches)('refuses to stage a $name built before the snapshot getter', (branch) => {
  const { stage, staged } = stageFrom(branch, SNAPSHOT_GETTER)
  expect(stage).toThrow(/snapshot getter patch/)
  expect(existsSync(staged)).toBe(false)
})

it.each(branches)('refuses to stage a $name with write-only client stdin', (branch) => {
  const { stage, staged } = stageFrom(branch, DUPLEX_STDIN)
  expect(stage).toThrow(/duplex stdin/)
  expect(existsSync(staged)).toBe(false)
})

it.each(branches)('stages a $name built with every required patch', (branch) => {
  const { stage, staged, source } = stageFrom(branch, null)
  stage()
  expect(readFileSync(staged)).toEqual(readFileSync(source))
})

it('checks the shared Windows target addon even when build/Release supports duplex stdin', () => {
  const root = mkdtempSync(join(tmpdir(), 'orcad-process-tree-'))
  roots.push(root)
  const target = { platform: 'win32', arch: 'arm64' }
  const dir = join(root, 'build', 'orca-napi-win32-arm64')
  const addon = join(dir, 'windows_process_tree.node')
  fakeAddon(join(root, 'build', 'Release', 'windows_process_tree.node'), null)
  fakeAddon(addon, DUPLEX_STDIN, 0xaa64)
  expect(windowsProcessTreeAddonPath(root, target.arch)).toBe(addon)
  const check = () => checkNativeBuildDirArtifacts('@vscode/windows-process-tree', dir, target)
  expect(check()).toMatch(/duplex stdin/)
  fakeAddon(addon, null, 0xaa64)
  expect(check()).toBeNull()
})
