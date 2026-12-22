import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { scanLumoUsageFiles } from './scanner'

it('counts only new replies in a fork even when the parent log is gone', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-lumo-usage-'))
  vi.stubEnv('LUMO_HOME', home)
  try {
    const folder = join(home, 'sessions', 'project')
    await mkdir(folder, { recursive: true })
    const header = {
      format: 1,
      session_id: '497aa22b-ff7f-41cf-8cf5-23d1edac7925',
      cwd: home,
      model: 'lumo-max',
      parent: { session_id: 'f1782711-d07f-46c6-9894-34ae194af029', seq: 2 }
    }
    const entries = [
      { kind: 'session', body: header },
      { kind: 'user', body: { text: 'First turn' } },
      { kind: 'assistant', body: { usage: { prompt_tokens: 1038, completion_tokens: 27 } } },
      { kind: 'checkpoint', body: { signed_seq: 2 } },
      { kind: 'user', body: { text: 'Continue here' } },
      { kind: 'assistant', body: { usage: { prompt_tokens: 1096, completion_tokens: 27 } } }
    ]
    const lines = entries.map((entry, seq) =>
      JSON.stringify({ seq, ts: 1797607029000 + seq, ...entry })
    )
    await writeFile(join(folder, '1797607029000_497aa22b.jsonl'), `${lines.join('\n')}\n`)

    const result = await scanLumoUsageFiles([])

    expect(result.sessions).toMatchObject([{ eventCount: 1, totalTokens: 1123 }])
    expect(result.dailyAggregates).toMatchObject([{ eventCount: 1, totalTokens: 1123 }])
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
