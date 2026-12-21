import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  buildWslClaudePluginMetadataCommand,
  parseWslClaudePluginMetadataOutput
} from './claude-plugin-skill-sources-wsl'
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

    const { stdout } = await run(posixSh, ['-c', buildWslSkillDiscoveryCommand(roots)], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    })
    const result = parseWslSkillDiscoveryOutput(stdout, roots, 42)
    const reviewText = Buffer.from(
      '---\nname: code-review\ndescription: Review code changes.\n---\n'
    ).toString('base64')
    expect(stdout.split(reviewText).length - 1).toBe(1)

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
    'sends linked text once without grep and preserves newline paths',
    async () => {
      const base = await mkdtemp(join(tmpdir(), 'orca-wsl-links-'))
      const tools = join(base, 'bin')
      await mkdir(tools)
      for (const tool of [
        'find',
        'realpath',
        'stat',
        'head',
        'base64',
        'tr',
        'awk',
        'mktemp',
        'mkfifo',
        'rm',
        'rmdir'
      ]) {
        const { stdout } = await run(posixSh, ['-c', `command -v ${tool}`])
        await symlink(stdout.trim(), join(tools, tool))
      }
      const present = join(base, 'skills')
      const linked = join(base, 'linked\nroot')
      const folder = join(present, "quote' [*]\\")
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'SKILL.md'), '---\nname: shared\n---\n')
      await symlink(present, linked)
      const roots = [root('first', present), root('second', linked)]
      const { stdout } = await run(posixSh, ['-c', buildWslSkillDiscoveryCommand(roots)], {
        env: { ...process.env, PATH: tools }
      })
      const text = Buffer.from('---\nname: shared\n---\n').toString('base64')
      expect(stdout.split(text).length - 1).toBe(1)
      expect(
        readWslSkillDiscoveryObservation(stdout, roots, 42).rows.map((row) => row.skill.name)
      ).toEqual(['shared', 'shared'])
    }
  )

  it('keeps only requested skills, by folder or frontmatter name', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-wsl-roundtrip-names-'))
    const write = async (folder: string, text: string): Promise<void> => {
      await mkdir(join(base, folder), { recursive: true })
      await writeFile(join(base, folder, 'SKILL.md'), text)
    }
    await write('planner', '---\nname: something-else\n---\n')
    await write('plan', '---\nname: planner\n---\n')
    await write('crlf', '\ufeff---\r\nname: "Planner "\r\n---\r\n')
    await write('review', '---\nname: code-review\n---\n')
    const roots = [root('base', base)]

    const { stdout } = await run(
      posixSh,
      ['-c', buildWslSkillDiscoveryCommand(roots, ['planner'])],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    )
    const folders = parseWslSkillDiscoveryOutput(stdout, roots, 42).skills.map((skill) =>
      skill.directoryPath.slice(base.length + 1)
    )
    expect(folders.sort()).toEqual(['crlf', 'plan', 'planner'])
  })

  // GNU/busybox `stat -c` sizes the file; macOS stat has no -c.
  it.skipIf(process.platform !== 'linux')('reads plugin metadata under POSIX sh', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-wsl-roundtrip-plugins-'))
    const present = join(base, 'installed_plugins.json')
    await writeFile(present, '{"plugins":{}}')
    const paths = [present, join(base, 'settings.json')]

    const { stdout } = await run(posixSh, ['-c', buildWslClaudePluginMetadataCommand(paths)], {
      encoding: 'utf8'
    })
    expect(parseWslClaudePluginMetadataOutput(stdout, paths.length)).toEqual([
      '{"plugins":{}}',
      null
    ])
  })
})
