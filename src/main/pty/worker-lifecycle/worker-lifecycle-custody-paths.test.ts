import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertWorkerLifecycleCustodyPaths } from './worker-lifecycle-custody-paths'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fixture() {
  const directory = realpathSync(mkdtempSync(join(process.cwd(), '.worker-custody-')))
  directories.push(directory)
  const cwd = join(directory, 'project')
  const host = join(directory, 'host')
  const writableTemp = join(directory, 'worker-temp')
  for (const path of [cwd, host, writableTemp]) {
    mkdirSync(path)
  }
  const helper = join(host, 'helper')
  writeFileSync(helper, '')
  return { directory, cwd, host, helper, writableTemp }
}

describe.skipIf(process.platform !== 'darwin')('worker lifecycle custody writable roots', () => {
  it('accepts separate host paths but rejects cwd, default tmp and either launch TMPDIR', async () => {
    const { cwd, helper, writableTemp } = fixture()
    const input = { cwd, env: {}, custodyPaths: [helper] }
    await expect(assertWorkerLifecycleCustodyPaths(input)).resolves.toBeUndefined()
    for (const path of [cwd, '/tmp', tmpdir()]) {
      await expect(
        assertWorkerLifecycleCustodyPaths({ ...input, custodyPaths: [path] })
      ).rejects.toThrow('writable roots')
    }
    await expect(
      assertWorkerLifecycleCustodyPaths({
        ...input,
        env: { TMPDIR: writableTemp },
        custodyPaths: [writableTemp]
      })
    ).rejects.toThrow('writable roots')
    await expect(
      assertWorkerLifecycleCustodyPaths({
        ...input,
        env: { TMPDIR: 'relative' }
      })
    ).rejects.toThrow()
  })

  it('checks symlink targets and intermediate writable paths even when the final target is outside', async () => {
    const { directory, cwd, host } = fixture()
    const inner = join(cwd, 'back-out')
    symlinkSync(host, inner)
    const outer = join(directory, 'via-project')
    symlinkSync(cwd, outer)
    const input = { cwd, env: {} }
    await expect(
      assertWorkerLifecycleCustodyPaths({
        ...input,
        custodyPaths: [join(outer, 'back-out', 'helper')]
      })
    ).rejects.toThrow('writable roots')
    const safeAlias = join(directory, 'host-alias')
    symlinkSync(host, safeAlias)
    await expect(
      assertWorkerLifecycleCustodyPaths({ ...input, custodyPaths: [join(safeAlias, 'helper')] })
    ).resolves.toBeUndefined()
    await expect(
      assertWorkerLifecycleCustodyPaths({ ...input, custodyPaths: [cwd.toUpperCase()] })
    ).rejects.toThrow()
  })

  it('checks missing configuration ancestors and refuses dangling or writable intermediate links', async () => {
    const { directory, cwd, host } = fixture()
    const input = { cwd, env: {}, custodyPaths: [] }
    await expect(
      assertWorkerLifecycleCustodyPaths({
        ...input,
        possiblyMissingPaths: [join(host, 'absent', 'config.toml')]
      })
    ).resolves.toBeUndefined()
    const alias = join(directory, 'via-project')
    symlinkSync(cwd, alias)
    symlinkSync(host, join(cwd, 'back-out'))
    const broken = join(host, 'broken')
    symlinkSync(join(host, 'nonexistent'), broken)
    for (const path of [
      join(cwd, 'absent', 'config.toml'),
      join(alias, 'back-out', 'absent', 'config.toml'),
      join(broken, 'config.toml')
    ]) {
      await expect(
        assertWorkerLifecycleCustodyPaths({ ...input, possiblyMissingPaths: [path] })
      ).rejects.toThrow()
    }
  })
})
