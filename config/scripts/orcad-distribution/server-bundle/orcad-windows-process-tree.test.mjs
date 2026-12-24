import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SPAWN_WITH_JOB_LIST_EXPORT } from '../../native-build/windows/windows-process-tree-gyp-rebuild.mjs'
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
const CHILD_PIPE_SECURITY = 'pipe-security'

/** An x64 PE image carrying the strings the patched addon's checks look for, minus `omit`. */
function fakeAddon(path, omit) {
  const header = Buffer.alloc(0x48)
  header.write('MZ', 0, 'latin1')
  header.writeUInt32LE(0x40, 0x3c)
  header.write('PE\0\0', 0x40, 'latin1')
  header.writeUInt16LE(0x8664, 0x44)
  const strings = [
    'spawnOutsideJob',
    'createKillOnCloseJob',
    'releaseJob',
    'spawnSuspendedInJob',
    SPAWN_WITH_JOB_LIST_EXPORT,
    WALK_COMPLETION,
    SNAPSHOT_CREATION_TIMES,
    SNAPSHOT_GETTER,
    CHILD_PIPE_SECURITY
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

it.each(branches)('refuses a $name without job assignment at creation', (branch) => {
  const { stage, staged } = stageFrom(branch, SPAWN_WITH_JOB_LIST_EXPORT)
  expect(stage).toThrow(SPAWN_WITH_JOB_LIST_EXPORT)
  expect(existsSync(staged)).toBe(false)
})

it.each(branches)('refuses a $name whose child pipes other accounts can open', (branch) => {
  const { stage, staged } = stageFrom(branch, CHILD_PIPE_SECURITY)
  expect(stage).toThrow(/pipe access patch/)
  expect(existsSync(staged)).toBe(false)
})

it.each(branches)('stages a $name built with every reader patch', (branch) => {
  const { stage, staged, source } = stageFrom(branch, null)
  stage()
  expect(readFileSync(staged)).toEqual(readFileSync(source))
})
