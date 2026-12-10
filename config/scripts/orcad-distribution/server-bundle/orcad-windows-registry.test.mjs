import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { stageOrcadWindowsRegistry } from './orcad-windows-registry.mjs'

const roots = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'orcad-windows-registry-'))
  roots.push(root)
  mkdirSync(join(root, 'out'))
  return root
}

/** A PE header for `machine` (x64 0x8664, arm64 0xaa64), enough for the machine check. */
function fakeAddon(path, machine) {
  const header = Buffer.alloc(0x48)
  header.write('MZ', 0, 'latin1')
  header.writeUInt32LE(0x40, 0x3c)
  header.write('PE\0\0', 0x40, 'latin1')
  header.writeUInt16LE(machine, 0x44)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, header)
}

const built = (root, arch) =>
  join(root, '.build', 'windows-registry', arch, 'windows-registry.node')

it('stages the built addon into every Windows slot', () => {
  const root = tempRoot()
  fakeAddon(built(root, 'x64'), 0x8664)
  stageOrcadWindowsRegistry(root, join(root, 'out'), 'win32-x64', { platform: 'linux' })
  expect(existsSync(join(root, 'out', 'windows-registry.node'))).toBe(true)
})

it('fails the build when the addon is missing, rather than ship a slot without it', () => {
  const root = tempRoot()
  expect(() =>
    stageOrcadWindowsRegistry(root, join(root, 'out'), 'win32-arm64', { platform: 'darwin' })
  ).toThrow(/requires the Windows registry addon/)
})

it('refuses an addon built for the other architecture', () => {
  const root = tempRoot()
  fakeAddon(built(root, 'arm64'), 0x8664)
  expect(() =>
    stageOrcadWindowsRegistry(root, join(root, 'out'), 'win32-arm64', { platform: 'linux' })
  ).toThrow(/registry addon has/)
})

it('stages nothing for other targets', () => {
  const root = tempRoot()
  stageOrcadWindowsRegistry(root, join(root, 'out'), 'linux-x64', { platform: 'linux' })
  expect(existsSync(join(root, 'out', 'windows-registry.node'))).toBe(false)
})
