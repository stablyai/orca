import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { SkillScanRoot } from './skill-discovery-sources'
import { buildWslSkillDiscoveryCommand } from './skill-discovery-wsl'
import {
  parseWslSkillDiscoveryOutput,
  projectWslSkillDiscovery,
  readWslSkillDiscoveryObservation
} from './skill-discovery-wsl-observation'

const run = promisify(execFile)

// Run the generated Bash producer through the real parser so hand-built fixtures cannot hide protocol drift. macOS lacks GNU stat -c; missing mtime is allowed here.
function root(id: string, path: string): SkillScanRoot {
  return { id, label: id, path, sourceKind: 'home', providers: ['claude'], owner: 'claude' }
}

describe.skipIf(process.platform === 'win32')('WSL skill discovery script round-trip', () => {
  it('verifies the shipped CLI text only in the desktop projection of a shared scan', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-wsl-cli-'))
    const text = await readFile(join('skills', 'orca-cli', 'SKILL.md'), 'utf8')
    const copies = {
      current: text.replace(/\r?\n/g, '\r\n'),
      edited: `${text}edit`,
      previous: await readFile(
        new URL('./__fixtures__/orca-cli-12d744f2531.txt', import.meta.url),
        'utf8'
      )
    }
    const roots: SkillScanRoot[] = []
    for (const [id, markdown] of Object.entries(copies)) {
      const source = root(id, join(base, id))
      roots.push(source)
      const directory = join(source.path, 'orca-cli')
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'SKILL.md'), markdown)
    }
    const { stdout } = await run('bash', ['-c', buildWslSkillDiscoveryCommand(roots)])
    const scan = readWslSkillDiscoveryObservation(stdout, roots)
    const desktop = projectWslSkillDiscovery(scan, ['home'], ['orca-cli'], true)
    expect(
      Object.fromEntries(desktop.skills.map((skill) => [skill.sourceLabel, skill.wslBundledStatus]))
    ).toStrictEqual({
      current: 'up-to-date',
      edited: undefined,
      previous: 'update-available'
    })
    expect(
      projectWslSkillDiscovery(scan).skills.every((skill) => !('wslBundledStatus' in skill))
    ).toBe(true)
  })

  it('parses back exactly what the generated script emits', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-wsl-roundtrip-'))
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

    const { stdout } = await run('bash', ['-c', buildWslSkillDiscoveryCommand(roots)], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    })
    const result = parseWslSkillDiscoveryOutput(stdout, roots, 42)
    const reviewText = Buffer.from(
      '---\nname: code-review\ndescription: Review code changes.\n---\n'
    ).toString('base64')
    // Bash 3 (macOS) has no associative arrays, so the script sends every copy there.
    const bashMajor = Number((await run('bash', ['-c', 'echo "${BASH_VERSINFO[0]}"'])).stdout)
    expect(stdout.split(reviewText).length - 1).toBe(bashMajor >= 4 ? 1 : 2)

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
})
