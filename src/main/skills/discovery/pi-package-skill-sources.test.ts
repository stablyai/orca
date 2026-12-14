import { chmod, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverPiPackageSkillSources, resolvePiAgentDir } from './pi-package-skill-sources'
import { matchesPiSkillGlob, matchesPiSkillPattern } from './pi-package-skill-glob'
import { resolvePiPackageRoot } from './pi-package-source-path'

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-pi-pkg-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('resolvePiPackageRoot', () => {
  it('rejects unsafe git and npm package specs without falling back to local paths', () => {
    const base = { piAgentDir: '/home/u/.pi/agent', homeDir: '/home/u', cwd: '/repo' }
    expect(
      resolvePiPackageRoot({ ...base, scope: 'project', source: 'git:a/../../../../tmp' })
    ).toBeNull()
    expect(
      resolvePiPackageRoot({ ...base, scope: 'user', source: 'https://github.com/only-one' })
    ).toBeNull()
    expect(resolvePiPackageRoot({ ...base, scope: 'user', source: 'npm:../evil' })).toBeNull()
    expect(resolvePiPackageRoot({ ...base, scope: 'user', source: 'npm:.' })).toBeNull()
    const expectedLocalRoot = resolve(base.homeDir, 'my-pkg')
    expect(resolvePiPackageRoot({ ...base, scope: 'user', source: '~\\my-pkg' })).toEqual({
      packageKey: `local:${process.platform === 'win32' ? expectedLocalRoot.toLowerCase() : expectedLocalRoot}`,
      packageRoot: expectedLocalRoot,
      labelName: 'my-pkg'
    })
    expect(
      resolvePiPackageRoot({ ...base, scope: 'user', source: 'npm:@scope/pkg@^1.2.0' })
    ).toEqual({
      packageKey: 'npm:@scope/pkg',
      packageRoot: resolve(base.piAgentDir, 'npm', 'node_modules', '@scope', 'pkg'),
      labelName: '@scope/pkg'
    })
    expect(
      resolvePiPackageRoot({ ...base, scope: 'user', source: 'git:org/repo@v1' })?.packageRoot
    ).toBe(resolve(base.piAgentDir, 'git', 'github.com', 'org', 'repo'))
  })
})

describe('discoverPiPackageSkillSources', () => {
  it('expands prefixed, multi-segment, ? and ** glob patterns in pi.skills', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const pkg = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'globs')
    await mkdir(join(pkg, 'skills', 'dev-a'), { recursive: true })
    await mkdir(join(pkg, 'skills', 'my-1'), { recursive: true })
    await mkdir(join(pkg, 'skills', 'nested', 'deep-skill'), { recursive: true })
    await mkdir(join(pkg, 'packages', 'sub', 'skills', 'sub-skill'), { recursive: true })
    for (const dir of [
      'skills/dev-a',
      'skills/my-1',
      'skills/nested/deep-skill',
      'packages/sub/skills/sub-skill'
    ]) {
      await writeFile(join(pkg, dir, 'SKILL.md'), '# skill')
    }
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({
        pi: {
          skills: ['skills/dev-*', 'skills/my-?', 'skills/**/deep-skill', 'packages/*/skills']
        }
      })
    )
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({ packages: ['git:github.com/org/globs'] })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, env: {} })
    expect(sources.map((s) => s.path).sort()).toEqual(
      [
        join(pkg, 'packages', 'sub', 'skills', 'sub-skill'),
        join(pkg, 'skills', 'dev-a'),
        join(pkg, 'skills', 'my-1'),
        join(pkg, 'skills', 'nested', 'deep-skill')
      ].sort()
    )
  })

  it('applies !path/SKILL.md and wildcard parent exclusions and ignores file symlinks', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const pkg = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'excl')
    await mkdir(join(pkg, 'skills', 'keep'), { recursive: true })
    await mkdir(join(pkg, 'skills', 'old'), { recursive: true })
    await mkdir(join(pkg, 'skills', 'legacy'), { recursive: true })
    await writeFile(join(pkg, 'skills', 'keep', 'SKILL.md'), '# keep')
    await writeFile(join(pkg, 'skills', 'old', 'SKILL.md'), '# old')
    await writeFile(join(pkg, 'skills', 'legacy', 'SKILL.md'), '# legacy')
    await writeFile(join(pkg, 'README.md'), 'readme')
    if (process.platform !== 'win32') {
      await symlink(join(pkg, 'README.md'), join(pkg, 'skills', 'README.md'))
    }
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({
        pi: { skills: ['./skills', '!./skills/old/SKILL.md', '!*/legacy'] }
      })
    )
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({ packages: ['git:github.com/org/excl'] })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, env: {} })
    expect(sources.map((s) => s.path)).toEqual([join(pkg, 'skills', 'keep')])
  })

  it('respects !, +, - operator precedence and project skills: [] overrides', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const cwd = join(root, 'project')
    const pkgA = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'pkg-a')
    const pkgB = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'pkg-b')
    await mkdir(join(pkgA, 'skills', 'foo'), { recursive: true })
    await mkdir(join(pkgA, 'skills', 'bar'), { recursive: true })
    await mkdir(join(pkgB, 'skills', 'baz'), { recursive: true })
    await writeFile(join(pkgA, 'skills', 'foo', 'SKILL.md'), '# foo')
    await writeFile(join(pkgA, 'skills', 'bar', 'SKILL.md'), '# bar')
    await writeFile(join(pkgB, 'skills', 'baz', 'SKILL.md'), '# baz')
    await mkdir(join(cwd, '.pi'), { recursive: true })
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({
        packages: [
          {
            source: 'git:github.com/org/pkg-a',
            skills: ['!**', '+skills/foo/SKILL.md', '+skills/bar', '-skills/bar/SKILL.md']
          },
          'git:github.com/org/pkg-b'
        ]
      })
    )
    await writeFile(
      join(cwd, '.pi', 'settings.json'),
      JSON.stringify({ packages: [{ source: 'git:github.com/org/pkg-b', skills: [] }] })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, cwd, env: {} })
    expect(sources.map((s) => s.path)).toEqual([join(pkgA, 'skills', 'foo')])
  })

  it('supports character classes safely and finite globs deeper than 4 segments', async () => {
    expect(matchesPiSkillGlob('skills/dev-[a-b]', 'skills/dev-a')).toBe(true)
    expect(matchesPiSkillGlob('skills/foo[!x]bar', 'skills/foo/bar')).toBe(false)
    expect(matchesPiSkillGlob('skills/foo[a/b]bar', 'skills/foo/bar')).toBe(false)
    expect(matchesPiSkillGlob('skills/[z-a]', 'skills/[z-a]')).toBe(true)
    expect(matchesPiSkillGlob(`${'a*'.repeat(25)}b`, `${'a'.repeat(30)}c`)).toBe(false)
    // Pi 1.8.0 minimatches settings filters, case-sensitively, against SKILL.md and its folder.
    const dir = (rel: string) => ({ rel, absolute: `/pkg/${rel}`, name: rel.split('/').at(-1)! })
    expect(matchesPiSkillPattern(dir('skills/group-a/my-skill'), ['skills/group-*'])).toBe(false)
    expect(matchesPiSkillPattern(dir('skills/group-a/my-skill'), ['skills/**'])).toBe(true)
    expect(matchesPiSkillPattern(dir('skills/group/deep'), ['skills/*/SKILL.md'])).toBe(false)
    expect(matchesPiSkillPattern(dir('skills/top'), ['skills/*/SKILL.*'])).toBe(true)
    expect(matchesPiSkillPattern(dir('skills/Foo'), ['skills/foo'])).toBe(false)
    expect(matchesPiSkillPattern(dir('skills/test'), ['skills/{lint,test}'])).toBe(true)
    expect(matchesPiSkillGlob('['.repeat(200_000), '[')).toBe(false)
    expect(matchesPiSkillPattern(dir('skills/x'), ['{'.repeat(200_000)])).toBe(false)

    const root = await createTempDir()
    const home = join(root, 'home')
    const pkg = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'deep')
    const deepSkill = join(pkg, 'skills', 'a', 'b', 'c', 'd', 'e-1')
    await mkdir(deepSkill, { recursive: true })
    await writeFile(join(deepSkill, 'SKILL.md'), '# deep')
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ pi: { skills: ['skills/*/*/*/*/e-[0-9]', 'skills/[z-a]'] } })
    )
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({ packages: ['git:github.com/org/deep'] })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, env: {} })
    expect(sources.map((s) => s.path)).toEqual([deepSkill])
  })

  it('keeps manifest roots under a parent skills filter without expanding outside manifest', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const pkg = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'parent-filter')
    await mkdir(join(pkg, 'skills', 'foo'), { recursive: true })
    await mkdir(join(pkg, 'skills', 'bar'), { recursive: true })
    await mkdir(join(pkg, 'skills', 'outside'), { recursive: true })
    for (const name of ['foo', 'bar', 'outside']) {
      await writeFile(join(pkg, 'skills', name, 'SKILL.md'), `# ${name}`)
    }
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ pi: { skills: ['./skills/foo', './skills/bar'] } })
    )
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({
        packages: [{ source: 'git:github.com/org/parent-filter', skills: ['skills/*'] }]
      })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, env: {} })
    expect(sources.map((s) => s.path).sort()).toEqual(
      [join(pkg, 'skills', 'bar'), join(pkg, 'skills', 'foo')].sort()
    )
  })

  it('falls back to user-installed package root when project settings only filter skills', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const cwd = join(root, 'project')
    const pkg = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'shared')
    await mkdir(join(pkg, 'skills', 'keep'), { recursive: true })
    await mkdir(join(pkg, 'skills', 'noisy'), { recursive: true })
    await writeFile(join(pkg, 'skills', 'keep', 'SKILL.md'), '# keep')
    await writeFile(join(pkg, 'skills', 'noisy', 'SKILL.md'), '# noisy')
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({ packages: ['git:github.com/org/shared'] })
    )
    await mkdir(join(cwd, '.pi'), { recursive: true })
    await writeFile(
      join(cwd, '.pi', 'settings.json'),
      JSON.stringify({
        packages: [{ source: 'git:github.com/org/shared', skills: ['!skills/noisy'] }]
      })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, cwd, env: {} })
    expect(sources.map((s) => s.path)).toEqual([join(pkg, 'skills', 'keep')])
  })

  it('fails closed on malformed settings only when asked, and treats missing settings as empty', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const cwd = join(root, 'project')
    await mkdir(join(cwd, '.pi'), { recursive: true })
    await writeFile(join(cwd, '.pi', 'settings.json'), '{ "packages": [')

    const args = { homeDir: home, cwd, env: {}, skipUserSettings: true }
    await expect(discoverPiPackageSkillSources(args)).resolves.toEqual([])
    await expect(
      discoverPiPackageSkillSources({ ...args, forDeleteProtection: true })
    ).rejects.toThrow('Unreadable Pi settings')
    await expect(
      discoverPiPackageSkillSources({
        ...args,
        cwd: join(root, 'none'),
        forDeleteProtection: true
      })
    ).resolves.toEqual([])
  })

  it('expands ~ in PI_CODING_AGENT_DIR and matches basename skill filters', async () => {
    expect(
      resolvePiAgentDir({ homeDir: '/home/u', env: { PI_CODING_AGENT_DIR: '~/.config/pi' } })
    ).toBe(resolve('/home/u', '.config', 'pi'))

    const root = await createTempDir()
    const home = join(root, 'home')
    const pkg = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'basenames')
    await mkdir(join(pkg, 'skills', 'foo'), { recursive: true })
    await mkdir(join(pkg, 'skills', 'noisy'), { recursive: true })
    await writeFile(join(pkg, 'skills', 'foo', 'SKILL.md'), '# foo')
    await writeFile(join(pkg, 'skills', 'noisy', 'SKILL.md'), '# noisy')

    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({ packages: [{ source: 'git:github.com/org/basenames', skills: ['foo'] }] })
    )
    expect(
      (await discoverPiPackageSkillSources({ homeDir: home, env: {} })).map((s) => s.path)
    ).toEqual([join(pkg, 'skills', 'foo')])

    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({ packages: [{ source: 'git:github.com/org/basenames', skills: ['!noisy'] }] })
    )
    expect(
      (await discoverPiPackageSkillSources({ homeDir: home, env: {} })).map((s) => s.path)
    ).toEqual([join(pkg, 'skills', 'foo')])
  })

  async function writeSkills(pkg: string, dirs: readonly string[]): Promise<void> {
    for (const dir of dirs) {
      await mkdir(join(pkg, dir), { recursive: true })
      await writeFile(join(pkg, dir, 'SKILL.md'), `# ${dir}`)
    }
  }

  it('reads object entries and empty user filters as Pi 1.8.0 does', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const cwd = join(root, 'project')
    const npm = join(home, '.pi', 'agent', 'npm', 'node_modules')
    for (const name of ['object', 'plain', 'base']) {
      await writeSkills(join(npm, name), ['skills/foo', 'skills/bar'])
      await writeFile(join(npm, name, 'package.json'), JSON.stringify({ pi: { extensions: [] } }))
    }
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({
        packages: [
          { source: 'npm:object', extensions: [] },
          'npm:plain',
          { source: 'npm:base', skills: [] }
        ]
      })
    )
    await mkdir(join(cwd, '.pi'), { recursive: true })
    await writeFile(
      join(cwd, '.pi', 'settings.json'),
      JSON.stringify({
        packages: [{ source: 'npm:base', autoload: false, skills: ['+skills/foo'] }]
      })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, cwd, env: {} })
    expect(sources.map((s) => s.path).sort()).toEqual(
      [
        join(npm, 'object', 'skills', 'bar'),
        join(npm, 'object', 'skills', 'foo'),
        join(npm, 'base', 'skills', 'foo')
      ].sort()
    )
  })

  it('applies globs, exclusions and exact -path to final skills at any depth', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const pkg = join(home, '.pi', 'agent', 'git', 'github.com', 'org', 'deep-filters')
    await writeSkills(pkg, [
      'skills/a/b/c/d/lint',
      'skills/a/b/c/d/hidden',
      'skills/group/a',
      'skills/group/b'
    ])
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ pi: { skills: ['skills/**/lint', 'skills/**/hidden', 'skills/group'] } })
    )
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({
        packages: [
          {
            source: 'git:github.com/org/deep-filters',
            skills: ['!**/hidden', '-skills/group/a']
          }
        ]
      })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, env: {} })
    expect(sources.map((s) => s.path).sort()).toEqual(
      [join(pkg, 'skills', 'a', 'b', 'c', 'd', 'lint'), join(pkg, 'skills', 'group', 'b')].sort()
    )
  })

  it('layers project autoload:false over the user selection and filters the conventional folder', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const cwd = join(root, 'project')
    const pkg = join(home, '.pi', 'agent', 'npm', 'node_modules', 'tool')
    const optIn = join(home, '.pi', 'agent', 'npm', 'node_modules', 'opt-in')
    await writeSkills(pkg, ['skills/x', 'skills/y', 'skills/z'])
    await writeSkills(optIn, ['skills/a', 'skills/b'])
    await writeFile(join(pkg, 'package.json'), JSON.stringify({ pi: { extensions: ['ext.js'] } }))
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({
        packages: [
          { source: 'npm:tool', skills: ['x', 'y'] },
          { source: 'npm:opt-in', autoload: false, skills: ['+skills/a'] }
        ]
      })
    )
    await mkdir(join(cwd, '.pi'), { recursive: true })
    await writeFile(
      join(cwd, '.pi', 'settings.json'),
      JSON.stringify({ packages: [{ source: 'npm:tool', autoload: false, skills: ['-skills/y'] }] })
    )

    const sources = await discoverPiPackageSkillSources({ homeDir: home, cwd, env: {} })
    expect(sources.map((s) => s.path).sort()).toEqual(
      [join(pkg, 'skills', 'x'), join(optIn, 'skills', 'a')].sort()
    )
  })

  it('guards both installed copies and fails closed on an unusable manifest for delete', async () => {
    const root = await createTempDir()
    const home = join(root, 'home')
    const cwd = join(root, 'project')
    const userCopy = join(home, '.pi', 'agent', 'npm', 'node_modules', 'tool')
    const projectCopy = join(cwd, '.pi', 'npm', 'node_modules', 'tool')
    const broken = join(home, '.pi', 'agent', 'npm', 'node_modules', 'broken')
    await writeSkills(userCopy, ['skills/a'])
    await writeSkills(projectCopy, ['skills/a'])
    const deltaUserCopy = join(home, '.pi', 'agent', 'npm', 'node_modules', 'delta')
    const deltaProjectCopy = join(cwd, '.pi', 'npm', 'node_modules', 'delta')
    await writeSkills(deltaUserCopy, ['skills/a'])
    await writeSkills(deltaProjectCopy, ['skills/a'])
    await writeSkills(broken, ['custom/foo'])
    await writeFile(join(broken, 'package.json'), '{ "pi": ')
    const linkedSkill = join(root, 'agents-skills', 'foo')
    await writeSkills(join(root, 'agents-skills'), ['foo'])
    await symlink(
      linkedSkill,
      join(userCopy, 'skills', 'link'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({ packages: ['npm:tool', 'npm:delta'] })
    )
    await writeFile(
      join(cwd, '.pi', 'settings.json'),
      JSON.stringify({
        packages: [
          { source: 'npm:tool', skills: [] },
          { source: 'npm:delta', autoload: false, skills: ['-skills/a'] }
        ]
      })
    )

    const sources = await discoverPiPackageSkillSources({
      homeDir: home,
      cwd,
      env: {},
      forDeleteProtection: true
    })
    // A linked skill folder resolves outside the package, so it is guarded by its own root.
    expect(sources.map((s) => s.path)).toEqual(
      expect.arrayContaining([
        join(projectCopy, 'skills'),
        join(userCopy, 'skills'),
        join(userCopy, 'skills', 'link'),
        join(deltaProjectCopy, 'skills'),
        join(deltaUserCopy, 'skills')
      ])
    )

    await writeFile(
      join(home, '.pi', 'agent', 'settings.json'),
      JSON.stringify({ packages: ['npm:tool', 'npm:broken'] })
    )
    await expect(
      discoverPiPackageSkillSources({ homeDir: home, cwd, env: {}, forDeleteProtection: true })
    ).rejects.toThrow()

    // An unlistable folder may hide links, so delete cannot read it as empty.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      await writeFile(
        join(home, '.pi', 'agent', 'settings.json'),
        JSON.stringify({ packages: ['npm:tool'] })
      )
      const locked = join(userCopy, 'skills', 'locked')
      await mkdir(locked)
      await chmod(locked, 0o000)
      try {
        await expect(
          discoverPiPackageSkillSources({ homeDir: home, cwd, env: {}, forDeleteProtection: true })
        ).rejects.toThrow()
      } finally {
        await chmod(locked, 0o755)
      }

      const exact = join(home, '.pi', 'agent', 'npm', 'node_modules', 'exact')
      await writeSkills(exact, ['hidden'])
      await writeFile(
        join(exact, 'package.json'),
        JSON.stringify({ pi: { skills: ['hidden/SKILL.md'] } })
      )
      await writeFile(
        join(home, '.pi', 'agent', 'settings.json'),
        JSON.stringify({ packages: ['npm:exact'] })
      )
      await chmod(join(exact, 'hidden'), 0o000)
      try {
        await expect(
          discoverPiPackageSkillSources({ homeDir: home, cwd, env: {}, forDeleteProtection: true })
        ).rejects.toThrow()
      } finally {
        await chmod(join(exact, 'hidden'), 0o755)
      }
    }
  })
})
