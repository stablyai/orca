import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadMergedConfig, roleInstructions } from '.'

const dirs: string[] = []

async function layer(role: string, rules: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'role-rules-'))
  dirs.push(root)
  await mkdir(join(root, 'roles'))
  await mkdir(join(root, 'rules'))
  await writeFile(join(root, 'roles', 'worker.yaml'), `role: worker\n${role}`)
  for (const [file, text] of Object.entries(rules)) {
    await writeFile(join(root, 'rules', file), text)
  }
  return root
}

const workerText = async (roots: { org: string; repo?: string }): Promise<string> =>
  roleInstructions((await loadMergedConfig(roots)).rolePacks[0])

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('rules of a role', () => {
  it('puts the full rules after the prompt, in the order listed', async () => {
    const org = await layer('prompt: Build it.\nrules: [worker.md, common.md]\n', {
      'common.md': '1. Ask first.\n',
      'worker.md': '2. Test it.\n'
    })
    expect(await workerText({ org })).toBe(
      'Build it.\n\nRules (worker.md):\n\n2. Test it.\n\nRules (common.md):\n\n1. Ask first.'
    )
  })

  it('keeps the org rules when a repo layer uses the same file name', async () => {
    const org = await layer('prompt: Build it.\nrules: [common.md]\n', {
      'common.md': 'Never merge.'
    })
    const repo = await layer('rules: [common.md]\n', { 'common.md': 'Use tabs.' })
    expect(await workerText({ org, repo })).toBe(
      'Build it.\n\nRules (common.md):\n\nNever merge.\n\nRules (common.md):\n\nUse tabs.'
    )
  })

  it.each([
    ['a missing file', 'rules: [gone.md]\n', {}, /names rules\/gone\.md, which does not exist/],
    ['an empty file', 'rules: [a.md]\n', { 'a.md': ' \n' }, /rules\/a\.md is empty/],
    ['a path outside the folder', 'rules: [../secret.md]\n', {}, /Name a \.md file/],
    ['too much text', 'rules: [a.md]\n', { 'a.md': 'x'.repeat(70_000) }, /longer than 64 KB/]
  ])('refuses %s', async (_label, role, rules, message) => {
    const org = await layer(role, rules)
    await expect(loadMergedConfig({ org })).rejects.toThrow(message)
  })

  it.skipIf(process.platform === 'win32')('refuses a link out of the config folder', async () => {
    const outside = await layer('', { 'private.md': 'private' })
    const org = await layer('rules: [a.md]\n', {})
    await symlink(join(outside, 'rules', 'private.md'), join(org, 'rules', 'a.md'))
    await expect(loadMergedConfig({ org })).rejects.toThrow(/links outside the config folder/)
  })
})
