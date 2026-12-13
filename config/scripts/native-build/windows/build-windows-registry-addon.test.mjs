import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { reusePreparedWindowsRegistryAddon } from './build-windows-registry-addon.mjs'

const roots = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A checkout whose native preparation left an x64 addon in the package's build dir. */
function preparedRoot() {
  const root = mkdtempSync(join(tmpdir(), 'windows-registry-reuse-'))
  roots.push(root)
  const prepared = join(root, 'native/windows-registry/build/Release/orca_windows_registry.node')
  const header = Buffer.alloc(0x48)
  header.write('MZ', 0, 'latin1')
  header.writeUInt32LE(0x40, 0x3c)
  header.write('PE\0\0', 0x40, 'latin1')
  header.writeUInt16LE(0x8664, 0x44)
  mkdirSync(dirname(prepared), { recursive: true })
  writeFileSync(prepared, header)
  return root
}

const ready = () => ({ code: 0, timedOut: false, stdout: 'windows-registry-ready' })
const host = { platform: 'win32', hostArch: 'x64' }

it('copies the prepared host-arch addon when it loads with the current contract', () => {
  const root = preparedRoot()
  const output = join(root, 'out', 'windows-registry.node')
  expect(reusePreparedWindowsRegistryAddon('x64', output, { root, ...host, run: ready })).toBe(true)
  expect(existsSync(output)).toBe(true)
})

it('builds instead when the prepared addon fails its contract probe', () => {
  const root = preparedRoot()
  const output = join(root, 'out', 'windows-registry.node')
  const stale = () => ({ code: 2, timedOut: false, stdout: '' })
  expect(reusePreparedWindowsRegistryAddon('x64', output, { root, ...host, run: stale })).toBe(
    false
  )
  expect(existsSync(output)).toBe(false)
})

it('never reuses across architectures, which need the cross-build', () => {
  const root = preparedRoot()
  const output = join(root, 'out', 'windows-registry.node')
  expect(reusePreparedWindowsRegistryAddon('arm64', output, { root, ...host, run: ready })).toBe(
    false
  )
})
