import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { deliverMuseBotInstructions } from './muse-bot-instructions'

it('writes Muse instructions only to an Orca-managed non-Git bot home', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-muse-rules-'))
  const botsRoot = join(root, 'bots')
  const cwd = join(botsRoot, 'test-bot')
  const rules = join(cwd, 'AGENTS.md')
  const input = { cwd, text: 'Follow the bot rules.' }
  try {
    await mkdir(cwd, { recursive: true })
    await writeFile(join(cwd, 'bot.json'), '{}')
    await writeFile(rules, '# Workspace rules\n')
    await chmod(rules, 0o600)

    const first = await deliverMuseBotInstructions(input, botsRoot)
    const second = await deliverMuseBotInstructions({ ...input, text: 'Other rules.' }, botsRoot)
    expect(first.args).toEqual(['--trust-workspace'])
    // Other agents read this file too, so the text is there only while a session opens.
    expect(await readFile(rules, 'utf8')).toBe('# Workspace rules\n')
    const during = (text: string) =>
      `# Workspace rules\n\n<!-- orca:begin -->\n${text}\n<!-- orca:end -->\n`
    const opened = await first.aroundSessionOpen?.(cwd)
    const waiting = second.aroundSessionOpen?.(cwd)
    expect(await readFile(rules, 'utf8')).toBe(during('Follow the bot rules.'))
    await opened?.()
    const undoSecond = await waiting
    expect(await readFile(rules, 'utf8')).toBe(during('Other rules.'))
    await undoSecond?.()
    const untouched = '# Workspace rules\n'
    expect(await readFile(rules, 'utf8')).toBe(untouched)

    for (const gitMarker of [join(cwd, '.git'), join(root, '.git')]) {
      await writeFile(gitMarker, 'gitdir: /example/worktree')
      await expect(deliverMuseBotInstructions(input, botsRoot)).rejects.toThrow(
        'require an Orca bot home outside Git'
      )
      expect(await readFile(rules, 'utf8')).toBe(untouched)
      await rm(gitMarker)
    }
    await expect(deliverMuseBotInstructions(input, root)).rejects.toThrow(
      'require an Orca bot home outside Git'
    )
    expect(await readFile(rules, 'utf8')).toBe(untouched)

    const userRules = join(root, 'user-rules.md')
    await writeFile(userRules, 'Leave these rules alone.')
    await rm(rules)
    await symlink(userRules, rules)
    const linked = await deliverMuseBotInstructions(input, botsRoot)
    await expect(linked.aroundSessionOpen?.(cwd)).rejects.toThrow(
      'could not write standing instructions to AGENTS.md'
    )
    expect(await readFile(userRules, 'utf8')).toBe('Leave these rules alone.')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
