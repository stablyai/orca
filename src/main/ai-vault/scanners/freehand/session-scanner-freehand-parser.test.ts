import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildAiVaultResumeCommand } from '../../../../shared/ai-vault/resume/ai-vault-resume-command'
import { parseFreehandSessionFile } from './session-scanner-freehand-parser'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('parseFreehandSessionFile', () => {
  it('parses session metadata, model, stripped user prompts, assistant replies, and token totals', async () => {
    const rootDir = makeTempDir('orca-fh-vault-')
    const sessionId = '20261203-130259-972b6d'
    const sessionDir = join(rootDir, sessionId)
    mkdirSync(join(sessionDir, 'log'), { recursive: true })
    mkdirSync(join(sessionDir, '.state'), { recursive: true })

    const sessionPath = join(sessionDir, 'session.json')
    writeFileSync(
      sessionPath,
      JSON.stringify({
        id: sessionId,
        cwd: '/Users/dev/project',
        project: '/Users/dev/project',
        created: '2026-12-03T13:02:59+0800',
        interactive: true,
        title: 'Investigate auth bug'
      })
    )
    writeFileSync(
      join(sessionDir, 'config.json'),
      JSON.stringify({ model: 'gpt-6.1-sol', workdir: '/Users/dev/project' })
    )
    writeFileSync(
      join(sessionDir, '.state', 'meta.json'),
      JSON.stringify({ input_tokens: 1200, output_tokens: 340 })
    )
    writeFileSync(
      join(sessionDir, 'log', 'journal.jsonl'),
      `${[
        JSON.stringify({
          ts: 1796274185.2,
          kind: 'user',
          text: '<context>\n<environment>\ncwd: /Users/dev/project\n</environment>\n</context>\n\nCheck login flow'
        }),
        JSON.stringify({
          ts: 1796274190.5,
          kind: 'model_call',
          model: 'claude-opus-5-5',
          input_tokens: 500,
          output_tokens: 120
        }),
        JSON.stringify({
          ts: 1796274191,
          kind: 'assistant',
          text: 'Found the stale cookie check in auth.ts.'
        })
      ].join('\n')}\n`
    )

    const session = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274191000, modifiedAt: '2026-12-03T05:03:11.000Z' },
      'darwin'
    )
    expect(session).not.toBeNull()
    expect(session?.agent).toBe('freehand')
    expect(session?.sessionId).toBe(sessionId)
    expect(session?.cwd).toBe('/Users/dev/project')
    expect(session?.title).toBe('Investigate auth bug')
    expect(session?.model).toBe('claude-opus-5-5')
    expect(session?.messageCount).toBe(2)
    expect(session?.totalTokens).toBe(1540)
    expect(session?.previewMessages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Check login flow'],
      ['assistant', 'Found the stale cookie check in auth.ts.']
    ])

    expect(
      buildAiVaultResumeCommand({
        agent: 'freehand',
        sessionId,
        cwd: '/Users/dev/project',
        platform: 'darwin'
      })
    ).toBe("cd '/Users/dev/project' && freehand --resume '20261203-130259-972b6d'")
  })

  it('skips empty placeholder session directories with no messages or title', async () => {
    const rootDir = makeTempDir('orca-fh-empty-')
    const sessionDir = join(rootDir, '20261203-140000-000000')
    mkdirSync(sessionDir, { recursive: true })
    const sessionPath = join(sessionDir, 'session.json')
    writeFileSync(
      sessionPath,
      JSON.stringify({ id: '20261203-140000-000000', cwd: '/tmp', interactive: true })
    )
    const session = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274200000, modifiedAt: '2026-12-03T05:03:20.000Z' },
      'darwin'
    )
    expect(session).toBeNull()
  })
})
