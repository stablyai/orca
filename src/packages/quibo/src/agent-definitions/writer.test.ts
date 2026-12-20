import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createDefinition, openDefinition, saveDefinition, setDefinitionEnabled } from './writer'

let base: string
let root: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'quibo-writer-'))
  root = join(base, 'project')
  await mkdir(join(root, '.claude/agents'), { recursive: true })
  await mkdir(join(base, 'outside'))
  await writeFile(join(base, 'outside/victim.md'), 'keep')
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

it('never writes outside the project folders, by name, path or link', async () => {
  const agent = { root, kind: 'agent' as const }
  const escapes = ['../x', 'a/b', '..', '/tmp/x', 'con']
  for (const name of escapes) {
    await expect(createDefinition({ ...agent, name, content: 'x' })).rejects.toThrow('name')
  }
  for (const path of ['../outside/victim.md', join(base, 'outside/victim.md'), 'README.md']) {
    await expect(saveDefinition({ ...agent, path, content: 'x', version: '' })).rejects.toThrow(
      'not a definition'
    )
  }
  await expect(
    createDefinition({
      ...agent,
      paths: { definitions: ['../outside/*.md'] },
      name: 'x',
      content: 'x'
    })
  ).rejects.toThrow('outside')

  // A junction needs no privilege on Windows.
  await symlink(join(base, 'outside'), join(root, '.claude/skills'), 'junction')
  await expect(createDefinition({ root, kind: 'skill', name: 'x', content: 'x' })).rejects.toThrow(
    'link'
  )
  await rm(join(root, '.claude/agents'), { recursive: true })
  await symlink(join(base, 'outside'), join(root, '.claude/agents'), 'junction')
  await expect(
    setDefinitionEnabled({ ...agent, path: '.claude/agents/victim.md', enabled: false })
  ).rejects.toThrow()
  expect(await readFile(join(base, 'outside/victim.md'), 'utf8')).toBe('keep')
})

it('keeps the content through edit, disable and enable, and refuses a stale save', async () => {
  const agent = { root, kind: 'agent' as const }
  const { path } = await createDefinition({ ...agent, name: 'reviewer', content: 'one' })
  const opened = await openDefinition({ ...agent, path })
  await saveDefinition({ ...agent, path, content: 'two', version: opened.version })
  await expect(
    saveDefinition({ ...agent, path, content: 'three', version: opened.version })
  ).rejects.toThrow('changed')
  const off = await setDefinitionEnabled({ ...agent, path, enabled: false })
  expect(off.path).toBe('.claude/agents/reviewer.md.disabled')
  await setDefinitionEnabled({ ...agent, path: off.path, enabled: true })
  expect(await readFile(join(root, path), 'utf8')).toBe('two')
})
