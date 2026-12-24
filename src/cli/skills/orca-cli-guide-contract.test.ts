import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { SKILL_GUIDE_GET_HANDLER } from './skill-guide-get'

// Agents load this text before any Orca command. Move detail to a page before raising it, but
// never drop a safety rule to fit: about 3,000 tokens.
// Plus the 65-char api-keys row, which keeps agents from asking the user to paste a key.
const MAX_CORE_CHARS = 12_000 + 65
const GUIDES = resolve(__dirname, 'guides')
const PAGES = join(GUIDES, 'orca-cli', 'references')

type Settings = Record<string, boolean>
const BOTH_ON = { artifactSharingEnabled: true, agentSkillSharingEnabled: true }

async function served(settings: Settings | null, flags: [string, string | boolean][] = []) {
  vi.stubEnv('ORCA_CLI_CWD', '')
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const context = {
    flags: new Map<string, string | boolean>([['topic', 'orca-cli'], ...flags]),
    json: false,
    client: {
      isRemote: false,
      call: async () => {
        if (!settings) {
          throw new Error('settings unreadable')
        }
        return { result: { settings } }
      }
    }
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: skills get reads only the flags, json and these two client members
    await SKILL_GUIDE_GET_HANDLER['skills get']!(context as unknown as HandlerContext)
    return stdout.mock.calls.map(([chunk]) => String(chunk)).join('')
  } finally {
    stdout.mockRestore()
  }
}

afterEach(() => vi.unstubAllEnvs())

describe('orca-cli guide contract', () => {
  it('stays small as printed with every feature on', async () => {
    const core = await served(BOTH_ON)
    expect(core).toMatch(/^# Orca CLI\n/)
    expect(core).not.toContain('host-capability')
    expect(core.length).toBeLessThanOrEqual(MAX_CORE_CHARS)
  })

  it('hides each publishing feature on its own, without a trace', async () => {
    const artifacts = /artifact|public link/i
    const skills = /skill-sharing|skill sharing|share installed skills/i
    const cases: [Settings | null, boolean, boolean][] = [
      [BOTH_ON, true, true],
      [{ ...BOTH_ON, agentSkillSharingEnabled: false }, true, false],
      [{ ...BOTH_ON, artifactSharingEnabled: false }, false, true],
      [{ ...BOTH_ON, artifactSharingBlockedByTeam: true }, false, true],
      [{ artifactSharingEnabled: false, agentSkillSharingEnabled: false }, false, false],
      [null, false, false]
    ]
    for (const [settings, showsArtifacts, showsSkills] of cases) {
      const core = await served(settings)
      expect(artifacts.test(core), JSON.stringify(settings)).toBe(showsArtifacts)
      expect(skills.test(core), JSON.stringify(settings)).toBe(showsSkills)
    }
  })

  it('names only pages that open', async () => {
    const core = await served(BOTH_ON)
    const [, table] = core.split('\n## Pages\n')
    const rows = [...table!.matchAll(/^\| .* \| `([a-z-]+)`.* \|$/gm)].map((match) => match[1]!)
    const inline = [...core.matchAll(/--reference ([a-z-]+)/g)].map((match) => match[1]!)
    const prose = [...core.matchAll(/`([a-z-]+)` page/g)].map((match) => match[1]!)
    const named = new Set([...rows, ...inline, ...prose])
    expect([...named].sort()).toEqual([
      'api-keys',
      'artifacts',
      'automations',
      'bots',
      'browser',
      'links',
      'messages',
      'plugins',
      'search',
      'skill-sharing',
      'worktrees'
    ])
    for (const page of named) {
      expect(await served(BOTH_ON, [['reference', page]])).toMatch(/\S/)
    }
  })

  it('never shows a worktree removal that discards work', () => {
    const sources = [
      join(GUIDES, 'orca-cli.md'),
      ...readdirSync(PAGES).map((name) => join(PAGES, name))
    ]
    const forced = sources.flatMap((path) =>
      readFileSync(path, 'utf8')
        .split(/\r?\n/)
        .filter((line) => /worktree (rm|remove|delete)\b[^`]*--force/.test(line))
    )
    expect(forced).toEqual([])
  })
})
