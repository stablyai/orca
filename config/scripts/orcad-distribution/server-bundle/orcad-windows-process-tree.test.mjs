import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { stageOrcadWindowsProcessTree } from './orcad-windows-process-tree.mjs'

const roots = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** An x64 PE image carrying the strings the patched addon's checks look for. */
function fakeAddon(path, { walkCompletion }) {
  const header = Buffer.alloc(0x48)
  header.write('MZ', 0, 'latin1')
  header.writeUInt32LE(0x40, 0x3c)
  header.write('PE\0\0', 0x40, 'latin1')
  header.writeUInt16LE(0x8664, 0x44)
  const exports = ['spawnOutsideJob', 'createKillOnCloseJob', 'releaseJob', 'spawnSuspendedInJob']
  if (walkCompletion) {
    exports.push('windows process walk stopped before the end of the list')
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.concat([header, Buffer.from(exports.join('\0'), 'latin1')]))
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

function stageFrom(branch, walkCompletion) {
  const root = mkdtempSync(join(tmpdir(), 'orcad-process-tree-'))
  roots.push(root)
  const out = join(root, 'out')
  mkdirSync(out)
  fakeAddon(branch.addon(root), { walkCompletion })
  return {
    stage: () => stageOrcadWindowsProcessTree(root, out, 'win32-x64', branch.host),
    staged: join(out, 'windows-process-tree.node'),
    source: branch.addon(root)
  }
}

// PR #54295: an addon built before the walk-completion patch returns partial process lists as complete.
it.each(branches)('refuses to stage a $name built before the walk-completion patch', (branch) => {
  const { stage, staged } = stageFrom(branch, false)
  expect(stage).toThrow(/partial process list/)
  expect(existsSync(staged)).toBe(false)
})

it.each(branches)('stages a $name built with the walk-completion patch', (branch) => {
  const { stage, staged, source } = stageFrom(branch, true)
  stage()
  expect(readFileSync(staged)).toEqual(readFileSync(source))
})
