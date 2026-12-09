import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createClaudeProfileReport } from '../claude-profile-report'
import { mergeClaudeProfilePromptHistory } from './claude-profile-prompt-history'

const race = vi.hoisted((): { destination?: string } => ({}))

vi.mock(import('node:fs'), async (importOriginal) => {
  const fs = await importOriginal()
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      const [path, , options] = args
      if (path === race.destination && typeof options === 'object' && options?.flag === 'wx') {
        delete race.destination
        fs.writeFileSync(path, '{"display":"other worker"}\n', { flag: 'wx' })
      }
      fs.writeFileSync(...args)
    }
  }
})

it('shares both prompt histories when another worker creates the destination first', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-prompt-history-'))
  const profile = join(root, 'profile')
  const home = join(root, 'default')
  const source = join(profile, 'history.jsonl')
  const destination = join(home, 'history.jsonl')
  try {
    mkdirSync(profile)
    mkdirSync(home)
    writeFileSync(source, '{"display":"legacy"}\n')
    race.destination = destination

    mergeClaudeProfilePromptHistory(profile, home, process.platform, createClaudeProfileReport())
    appendFileSync(source, '{"display":"later prompt"}\n')

    expect(readFileSync(destination, 'utf8')).toBe(
      '{"display":"other worker"}\n{"display":"legacy"}\n{"display":"later prompt"}\n'
    )
  } finally {
    delete race.destination
    rmSync(root, { recursive: true, force: true })
  }
})
