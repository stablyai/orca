import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as wsl from '../../wsl/execution/wsl-runner'
import { WslSkillInstallFilesystem } from '../filesystem/skill-wsl-install-filesystem'
import type { SkillScanRoot } from './skill-discovery-sources'
import { buildWslSkillDiscoveryCommand } from './skill-discovery-wsl'
import {
  parseWslSkillDiscoveryOutput,
  readWslSkillDiscoveryObservation
} from './skill-discovery-wsl-observation'

const run = promisify(execFile)
// dash where present (Linux CI's /bin/sh, and on macOS): a Bash-only script fails here.
const posixSh = existsSync('/bin/dash') ? '/bin/dash' : '/bin/sh'

// Run the generated sh producer through the real parser so hand-built fixtures cannot hide protocol drift. macOS lacks GNU stat -c; missing mtime is allowed here.
function root(id: string, path: string): SkillScanRoot {
  return { id, label: id, path, sourceKind: 'home', providers: ['claude'], owner: 'claude' }
}

describe.skipIf(process.platform === 'win32')('WSL skill discovery script round-trip', () => {
  it('reports mismatched and dangling install aliases as non-matches', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-wsl-alias-'))
    onTestFinished(() => rm(base, { recursive: true, force: true }))
    const runner = vi.spyOn(wsl, 'runWslProcess').mockImplementation(async ({ script, args }) => {
      if (!script) {
        throw new Error('expected a shell script')
      }
      const { stdout, stderr } = await run(posixSh, ['-c', script, 'sh', ...(args ?? [])])
      return { code: 0, stdout, stderr, timedOut: false, environmentResolved: true }
    })
    onTestFinished(() => runner.mockRestore())
    await mkdir(join(base, 'skill'))
    await mkdir(join(base, 'other'))
    await symlink('skill', join(base, 'alias'))
    const root = `//wsl.localhost/Ubuntu${base}`
    const filesystem = new WslSkillInstallFilesystem('Ubuntu', [root])
    expect(await filesystem.aliasTargets(`${root}/skill`, `${root}/alias`)).toBe(true)
    expect(await filesystem.aliasTargets(`${root}/other`, `${root}/alias`)).toBe(false)
    await rm(join(base, 'skill'), { recursive: true })
    expect(await filesystem.aliasTargets(`${root}/skill`, `${root}/alias`)).toBe(false)
    const recovery = { canonicalMoved: true }
    expect(await filesystem.aliasTargets(`${root}/skill`, `${root}/alias`, recovery)).toBe(true)
    expect(await filesystem.aliasTargets(`${root}/missing`, `${root}/alias`, recovery)).toBe(false)
  })

  it('parses back exactly what the generated script emits', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-wsl-roundtrip-'))
    onTestFinished(() => rm(base, { recursive: true, force: true }))
    const presentRoot = join(base, 'skills')
    await mkdir(join(presentRoot, 'review'), { recursive: true })
    await writeFile(
      join(presentRoot, 'review', 'SKILL.md'),
      '---\nname: code-review\ndescription: Review code changes.\n---\n'
    )
    await mkdir(join(presentRoot, 'plan'), { recursive: true })
    await writeFile(
      join(presentRoot, 'plan', 'SKILL.md'),
      '---\nname: planner\ndescription: Plan the work.\n---\n'
    )
    // A second root linking the same library gets each file's text once and still parses it.
    const linkedRoot = join(base, 'linked')
    await symlink(presentRoot, linkedRoot)
    const roots = [
      root('present', presentRoot),
      root('missing', join(base, 'absent')),
      root('linked', linkedRoot)
    ]

    const { stdout } = await run(posixSh, ['-c', buildWslSkillDiscoveryCommand(roots)], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    })
    const result = parseWslSkillDiscoveryOutput(stdout, roots, 42)
    const reviewText = Buffer.from(
      '---\nname: code-review\ndescription: Review code changes.\n---\n'
    ).toString('base64')
    // Without `stat -c` (macOS) every copy is sent.
    if (process.platform === 'linux') {
      expect(stdout.split(reviewText).length - 1).toBe(1)
    }

    expect(result.skills.map((skill) => skill.name).sort()).toEqual(['code-review', 'planner'])
    expect(result.skills.map((skill) => skill.description).sort()).toEqual([
      'Plan the work.',
      'Review code changes.'
    ])
    expect(result.sources.find((source) => source.id === 'present')?.exists).toBe(true)
    expect(result.sources.find((source) => source.id === 'missing')?.exists).toBe(false)
    expect(result.sources.find((source) => source.id === 'linked')?.exists).toBe(true)
    // The linked root's rows (sent without text) keep the first copy's summary.
    const linkedRows = readWslSkillDiscoveryObservation(stdout, roots, 42).rows.filter(
      (row) => row.skill.rootPath === linkedRoot
    )
    expect(linkedRows.map((row) => [row.skill.name, row.skill.description]).sort()).toEqual([
      ['code-review', 'Review code changes.'],
      ['planner', 'Plan the work.']
    ])
    for (const skill of result.skills) {
      expect(skill.skillFilePath.endsWith('/SKILL.md')).toBe(true)
      expect(skill.directoryPath).toBe(skill.skillFilePath.slice(0, -'/SKILL.md'.length))
    }
    expect(result.scannedAt).toBe(42)
  })

  it.skipIf(process.platform !== 'linux')(
    'merges synced copies only when every file in the folder is equal',
    async () => {
      const base = await mkdtemp(join(tmpdir(), 'orca-wsl-roundtrip-synced-'))
      const synced = join(base, 'skills', 'synced')
      for (const [account, name, script] of [
        ['a', 'same', 'v1'],
        ['b', 'same', 'v1'],
        ['a', 'edited', 'v1'],
        ['b', 'edited', 'v2'],
        ['a', 'linked', 'v1'],
        ['b', 'linked', 'v1']
      ]) {
        const folder = join(synced, account, name)
        await mkdir(join(folder, 'my scripts'), { recursive: true })
        await writeFile(join(folder, 'SKILL.md'), `---\nname: ${name}\n---\n`)
        await writeFile(join(folder, 'my scripts', 'run.py'), script)
      }
      await symlink('run.py', join(synced, 'b', 'linked', 'my scripts', 'alias.py'))
      const roots = [root('claude', join(base, 'skills'))]

      const { stdout } = await run(posixSh, ['-c', buildWslSkillDiscoveryCommand(roots)])
      const { skills } = parseWslSkillDiscoveryOutput(stdout, roots, 42)
      expect(skills.map((skill) => [skill.name, skill.copies?.length ?? 1])).toEqual([
        ['edited', 1],
        ['edited', 1],
        ['linked', 1],
        ['linked', 1],
        ['same', 2]
      ])
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'sends text once per canonical path, without grep, and never drops a hard link',
    async () => {
      const base = await mkdtemp(join(tmpdir(), 'orca-wsl-roundtrip-links-'))
      onTestFinished(() => rm(base, { recursive: true, force: true }))
      const tools = join(base, 'bin')
      await mkdir(tools)
      for (const tool of 'find realpath stat head base64 tr cat mktemp rm'.split(' ')) {
        const { stdout } = await run(posixSh, ['-c', `command -v ${tool}`])
        await symlink(stdout.trim(), join(tools, tool))
      }
      const library = join(base, 'skills')
      const linked = join(base, 'linked')
      const copies = join(base, 'copies')
      const folder = join(library, 'quote\' "$HOME" `id` [*]\\  x')
      await mkdir(folder, { recursive: true })
      await mkdir(join(copies, 'hard-link'), { recursive: true })
      const text = '---\nname: shared\n---\n'
      await writeFile(join(folder, 'SKILL.md'), text)
      await link(join(folder, 'SKILL.md'), join(copies, 'hard-link', 'SKILL.md'))
      await symlink(library, linked)
      const roots = [root('library', library), root('linked', linked), root('copies', copies)]

      const { stdout } = await run(posixSh, ['-c', buildWslSkillDiscoveryCommand(roots)], {
        env: { ...process.env, PATH: tools }
      })
      const rows = readWslSkillDiscoveryObservation(stdout, roots, 42).rows
      expect(rows.map((row) => row.skill.name)).toEqual(['shared', 'shared', 'shared'])
      const sent = stdout.split(Buffer.from(text).toString('base64')).length - 1
      expect(sent).toBe(2)
    }
  )
})
