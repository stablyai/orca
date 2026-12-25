import { link, mkdir, mkdtempDisposable, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { CliInstaller } from '../cli-installer'

// Keep temporary files real without starting PowerShell for each PATH permutation.
vi.mock('../../wsl/filesystem/drive-letter-kinds', () => ({
  queryDriveKindsOnce: async (letters: string[]) =>
    letters.map((letter) => ({ letter, share: null }))
}))

it('keeps Windows registration independent of the first orca.exe on PATH', async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), 'orca-precedence-'))
  const current = join(root.path, 'bin')
  const other = join(root.path, 'other CLI')
  const empty = join(root.path, 'empty')
  const alias = join(root.path, 'alias')
  for (const dir of [current, other, empty, alias]) {
    await mkdir(dir)
  }
  const bundled = join(current, 'orca.exe')
  const different = join(other, 'orca.exe')
  await writeFile(bundled, '')
  await writeFile(different, '')
  await link(bundled, join(alias, 'orca.exe'))

  const installer = (processPathEnv: string): CliInstaller =>
    new CliInstaller({
      platform: 'win32',
      isPackaged: true,
      appPath: root.path,
      resourcesPath: root.path,
      userDataPath: root.path,
      processPathEnv,
      userPathReader: async () => ({ state: 'success', value: current, expandable: false })
    })

  async function first(...entries: string[]): Promise<string | undefined> {
    const status = await installer(entries.join(';')).getStatus({ checkPathPrecedence: true })
    expect(status).toMatchObject({ state: 'installed', pathConfigured: true, commandPath: bundled })
    return status.shadowingCommandPath
  }

  expect(await first(empty, '', `"${other}"`, current)).toBe(different)
  expect(await first(current, other)).toBeUndefined()
  expect(await first(empty, current)).toBeUndefined()
  expect(await first(empty)).toBeUndefined()
  expect(await first(other)).toBe(different)
  expect(await first('\\\\server\\share', other, current)).toBeUndefined()
  expect(await first('.', other, current)).toBeUndefined()
  expect(await first(alias, other, current)).toBeUndefined()
  if (process.platform === 'win32') {
    const junction = join(root.path, 'junction')
    await symlink(empty, junction, 'junction')
    expect(await first(join(junction, 'bin'), other, current)).toBeUndefined()
  }
  expect((await installer(other).getStatus()).shadowingCommandPath).toBeUndefined()
})
