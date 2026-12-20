import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Definition } from '../../contracts'
import { writeDefinitions } from './definition-files'

let root: string
let repo: string

function git(...args: string[]): string {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
  return execFileSync('git', [...identity, ...args], { cwd: repo, encoding: 'utf8' }).trim()
}

const definition = (kind: Definition['kind'], name: string): Definition => ({
  kind,
  name,
  content: `org ${name}`,
  description: null,
  disabled: false,
  version: 1,
  updatedAt: '2026-01-01T00:00:00.000Z'
})

const read = (path: string) => readFile(join(repo, '.claude', path), 'utf8')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'definition-files-'))
  repo = join(root, 'repo')
  await mkdir(join(repo, '.claude/skills/mine'), { recursive: true })
  await mkdir(join(repo, '.claude/agents'))
  await writeFile(join(repo, '.claude/skills/mine/SKILL.md'), 'project skill')
  await writeFile(join(repo, '.claude/agents/mine.md'), 'project agent')
  git('init', '-b', 'main')
  git('add', '.')
  git('commit', '-m', 'first')
})

afterEach(() => rm(root, { recursive: true, force: true }))

it('adds definitions git never sees and leaves project files and other folders alone', async () => {
  const definitions = [
    definition('skill', 'mine'),
    definition('agent', 'mine'),
    definition('skill', 'deploy'),
    definition('agent', 'triage'),
    definition('skill', '../../../escaped'),
    definition('agent', '..\\..\\..\\escaped')
  ]
  await writeDefinitions(repo, definitions)

  expect(await read('skills/mine/SKILL.md')).toBe('project skill')
  expect(await read('agents/mine.md')).toBe('project agent')
  expect(await read('skills/deploy/SKILL.md')).toContain('org deploy')
  expect(await read('agents/quibo-org/triage.md')).toContain('org triage')
  expect((await readdir(join(repo, '.claude/agents/quibo-org'))).sort()).toEqual([
    '.gitignore',
    'triage.md'
  ])
  expect(await readdir(root)).toEqual(['repo'])
  git('add', '-A')
  expect(git('status', '--porcelain', '--untracked-files=all')).toBe('')

  await writeDefinitions(repo, [])
  expect(await readdir(join(repo, '.claude/skills'))).toEqual(['mine'])
  expect(await readdir(join(repo, '.claude/agents'))).toEqual(['mine.md'])
})

it('fills the blank frontmatter that would stop an agent from loading a file', async () => {
  const blank = '---\nname: \ndescription: \n---\n\nReview the diff.\n'
  await writeDefinitions(repo, [{ ...definition('agent', 'reviewer'), content: blank }])

  expect(await read('agents/quibo-org/reviewer.md')).toBe(
    '---\nname: reviewer\ndescription: Review the diff.\n---\n\nReview the diff.\n'
  )
})

it('never writes through a symlinked folder', async () => {
  const outside = join(root, 'outside')
  await mkdir(outside)
  await rm(join(repo, '.claude/skills'), { recursive: true })
  // A junction needs no privilege on Windows.
  await symlink(outside, join(repo, '.claude/skills'), 'junction')
  await writeDefinitions(repo, [definition('skill', 'deploy')])
  expect(await readdir(outside)).toEqual([])
})
