import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { JavaWorkspace } from './workspace'

const dirs: string[] = []
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'orca-java-selection-'))
  dirs.push(dir)
  const config = join(dir, 'workspace.txt')
  const applied: string[] = []
  const workspace = new JavaWorkspace(
    config,
    {
      async select(root) {
        applied.push(root)
      }
    },
    () => undefined
  )
  await workspace.status()
  return { workspace, config, applied }
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

it('drains accepted selections in order and rejects a late grant during shutdown', async () => {
  const { workspace, config, applied } = await fixture()
  const grant = workspace.select('trusted')
  const revoke = workspace.select('')
  const shutdown = workspace.stop()
  await expect(workspace.select('late')).rejects.toThrow('shutting down')
  expect(await grant).toBe('trusted')
  expect(await revoke).toBe('')
  await shutdown
  expect(applied).toEqual(['trusted', '', ''])
  expect(await readFile(config, 'utf8')).toBe('')
})

it('leaves the active selection unchanged after a failed save and allows retry', async () => {
  const { workspace, config, applied } = await fixture()
  await workspace.select('trusted')
  const dir = dirname(config)
  await rm(dir, { recursive: true })
  await writeFile(dir, 'not a directory')
  await expect(workspace.select('different')).rejects.toThrow()
  expect(await workspace.status()).toBe('trusted')
  expect(applied).toEqual(['trusted'])
  await rm(dir)
  await mkdir(dir)
  expect(await workspace.select('')).toBe('')
  expect(await readFile(config, 'utf8')).toBe('')
})
