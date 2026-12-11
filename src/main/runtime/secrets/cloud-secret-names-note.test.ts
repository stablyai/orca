import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  listableSecretNames,
  secretNamesBlock,
  startCloudSecretNamesNote,
  withSecretNamesBlock
} from './cloud-secret-names-note'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('secret names note', () => {
  it('lists only names an agent may see: no agent keys or Orca’s own variables', () => {
    expect(
      listableSecretNames(['NPM_TOKEN', 'ANTHROPIC_API_KEY', 'ORCA_SESSION_ENV_NAMES', 'DB_URL'])
    ).toEqual(['DB_URL', 'NPM_TOKEN'])
  })

  it('adds, replaces and removes only its own block', () => {
    const user = '# My notes\n\nUse pnpm.\n'
    const one = withSecretNamesBlock(user, secretNamesBlock(['DB_URL']))
    expect(one.startsWith(user.trimEnd())).toBe(true)
    expect(one).toContain('These environment variables are set here: DB_URL.')
    const two = withSecretNamesBlock(one, secretNamesBlock(['DB_URL', 'NPM_TOKEN']))
    expect(two.match(/orca-cloud-secrets:start/g)).toHaveLength(1)
    expect(two).toContain('DB_URL, NPM_TOKEN')
    expect(withSecretNamesBlock(two, null).trimEnd()).toBe(user.trimEnd())
  })

  it('writes the names (never values) into Claude’s and Codex’s user instructions', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-secret-note-'))
    dirs.push(home)
    await mkdir(join(home, '.claude'), { recursive: true })
    await writeFile(join(home, '.claude', 'CLAUDE.md'), '# Mine\n')
    const envFile = join(home, 'env', 'session.env')
    const stop = startCloudSecretNamesNote({
      home,
      envFile,
      readNames: async () => new Set(['DB_URL', 'CLAUDE_CODE_OAUTH_TOKEN']),
      log: () => {}
    })
    await expect
      .poll(() => readFile(join(home, '.codex', 'AGENTS.md'), 'utf8').catch(() => ''))
      .toContain('DB_URL')
    const claude = await readFile(join(home, '.claude', 'CLAUDE.md'), 'utf8')
    expect(claude.startsWith('# Mine')).toBe(true)
    expect(claude).toContain('DB_URL')
    expect(claude).not.toContain('CLAUDE_CODE_OAUTH_TOKEN')
    stop()
  })
})
