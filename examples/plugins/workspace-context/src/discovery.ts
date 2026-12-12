import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { Launch, Source } from './protocol'

export function inside(root: string, path: string) {
  const part = relative(root, path)
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`)
}

async function list(dir: string) {
  try {
    return (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'ENOTDIR'].includes(String(error.code))
    ) {
      return []
    }
    throw error
  }
}

async function targetOf(path: string) {
  try {
    const target = await realpath(path)
    return (await stat(target)).isFile() ? target : null
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(String(error.code))
    ) {
      return null
    }
    throw error
  }
}

const claude: Launch[] = ['Claude Code']
const codex: Launch[] = ['Codex CLI', 'Codex in Orca']
const gemini: Launch[] = ['Gemini CLI']
const grok: Launch[] = ['Grok Build']
const hermes: Launch[] = ['Hermes']

export async function discover(workspace: string, home: string) {
  const root = await realpath(workspace)
  const sources = new Map<string, Source>()
  const trusted = new Set<string>()

  async function add(
    dir: string,
    file: string,
    launches: Launch[],
    scope: Source['scope'],
    reason: string,
    skill?: string
  ) {
    const entry = join(dir, file)
    const target = await targetOf(entry)
    if (!target || !target.toLowerCase().endsWith('.md')) {
      return false
    }
    if (scope === 'User') {
      trusted.add(target)
    }
    if (scope === 'Project' && !inside(root, target) && !trusted.has(target)) {
      return false
    }
    const existing = sources.get(entry)
    if (existing) {
      for (const launch of launches) {
        if (!existing.launches.includes(launch)) {
          existing.launches.push(launch)
        }
      }
    } else {
      sources.set(entry, {
        entry,
        target,
        name: skill ?? basename(file),
        kind: skill ? 'Skills' : 'Instructions',
        scope,
        reason,
        launches: [...launches]
      })
    }
    return true
  }
  async function skills(dir: string, owners: Launch[], scope: Source['scope']) {
    for (const child of await list(dir)) {
      if (!child.name.startsWith('.') && (child.isDirectory() || child.isSymbolicLink())) {
        await add(
          dir,
          join(child.name, 'SKILL.md'),
          owners,
          scope,
          'Skill definition on disk',
          child.name
        )
      }
    }
  }
  async function rules(dir: string, owners: Launch[], scope: Source['scope']) {
    for (const child of await list(dir)) {
      if (child.name.endsWith('.md')) {
        await add(dir, child.name, owners, scope, 'Rules directory (conditions may apply)')
      }
    }
  }
  const codexHome = join(home, '.codex'),
    claudeHome = join(home, '.claude'),
    geminiHome = join(home, '.gemini')
  if (!(await add(codexHome, 'AGENTS.override.md', codex, 'User', 'User instruction file'))) {
    await add(codexHome, 'AGENTS.md', codex, 'User', 'User instruction file')
  }
  await add(claudeHome, 'CLAUDE.md', claude, 'User', 'User instruction file')
  await rules(join(claudeHome, 'rules'), claude, 'User')
  await add(geminiHome, 'GEMINI.md', gemini, 'User', 'User instruction file')
  await add(join(home, '.hermes'), 'SOUL.md', hermes, 'User', 'Default profile identity')
  const shared = [...codex, ...gemini, ...grok]
  await skills(join(home, '.agents', 'skills'), shared, 'User')
  await skills(join(claudeHome, 'skills'), [...claude, ...grok], 'User')
  await skills(join(codexHome, 'skills', '.system'), codex, 'User')
  await skills(join(geminiHome, 'skills'), gemini, 'User')
  await skills(join(home, '.grok', 'skills'), grok, 'User')
  await skills(join(home, '.hermes', 'skills'), hermes, 'User')

  let geminiNames = ['GEMINI.md']
  for (const settings of [
    join(geminiHome, 'settings.json'),
    join(root, '.gemini', 'settings.json')
  ]) {
    const actual = await targetOf(settings)
    if (!actual || (settings.startsWith(root + sep) && !inside(root, actual))) {
      continue
    }
    if ((await stat(actual)).size > 262144) {
      continue
    }
    try {
      const names: unknown = JSON.parse(await readFile(actual, 'utf8'))?.context?.fileName
      const configured = typeof names === 'string' ? [names] : names
      if (Array.isArray(configured)) {
        geminiNames = configured.filter(
          (n): n is string => typeof n === 'string' && basename(n) === n && n.endsWith('.md')
        )
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error
      }
    }
  }
  const hermesProject =
    (await add(root, '.hermes.md', hermes, 'Project', 'Hermes project instructions')) ||
    (await add(root, 'HERMES.md', hermes, 'Project', 'Hermes project instructions'))
  const owners = hermesProject ? codex : [...codex, ...hermes]
  const agentsFile =
    (await add(root, 'AGENTS.override.md', owners, 'Project', 'Directory instruction override')) ||
    (await add(root, 'AGENTS.md', owners, 'Project', 'Workspace instruction file'))
  if (!hermesProject && !agentsFile) {
    await add(root, 'CLAUDE.md', hermes, 'Project', 'Hermes project fallback')
  }
  await add(root, 'AGENTS.md', grok, 'Project', 'Workspace instruction file')
  for (const name of geminiNames) {
    await add(root, name, gemini, 'Project', 'Configured Gemini instruction filename')
  }
  let hasClaudeFile = false
  for (const name of ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']) {
    if (await add(root, name, [...claude, ...grok], 'Project', 'Claude-compatible project file')) {
      hasClaudeFile = true
    }
  }
  if (!hasClaudeFile) {
    for (const name of ['AGENTS.md', '.claude/AGENTS.md']) {
      await add(root, name, claude, 'Project', 'Claude project fallback')
    }
  }
  await rules(join(root, '.claude', 'rules'), [...claude, ...grok], 'Project')
  await skills(join(root, '.agents', 'skills'), [...shared, ...hermes], 'Project')
  await skills(join(root, '.claude', 'skills'), [...claude, ...grok], 'Project')
  await skills(join(root, '.gemini', 'skills'), gemini, 'Project')
  await skills(join(root, '.grok', 'skills'), grok, 'Project')
  await skills(join(root, '.hermes', 'skills'), hermes, 'Project')
  return { sources: [...sources.values()] }
}
