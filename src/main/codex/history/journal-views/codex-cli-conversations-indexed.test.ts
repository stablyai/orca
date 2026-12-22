import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { CODEX_CLI_CONVERSATIONS } from './codex-cli-conversations'

// Exercise the real read-only indexed lookup without the worker transport.
vi.mock('../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', async () => {
  const { readCodexGoneRunRollout } =
    await import('../../../foreign-sqlite-readers/readers/codex-gone-run-rollout')
  return {
    readCodexGoneRunRolloutFromWorker: (
      codexHomePath: string,
      sqliteHomeEnv: string | null,
      threadId: string
    ) => readCodexGoneRunRollout({ codexHomePath, sqliteHomeEnv, threadId })
  }
})

const THREAD = '00000000-0000-7000-8000-000000000001'
const LEAF = '00000000-0000-7000-8000-000000000002'

it('imports the state-indexed rollout segment, falling back to the thread-named rollout', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-codex-indexed-rollout-'))
  const store = join(home, 'sessions')
  try {
    vi.stubEnv('HOME', join(home, 'user'))
    vi.stubEnv('USERPROFILE', join(home, 'user'))
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(home, 'user-data'))
    const ancestor = join(store, '2026', '10', '29', `rollout-2026-10-29T16-06-51-${THREAD}.jsonl`)
    const leaf = join(
      store,
      '2026',
      '10',
      '30',
      `rollout-2026-10-30T16-06-51-${THREAD}_${LEAF}.jsonl`
    )
    await mkdir(dirname(ancestor), { recursive: true })
    await mkdir(dirname(leaf), { recursive: true })
    await writeFile(ancestor, '{}\n')
    await writeFile(leaf, '{}\n')
    const db = new DatabaseSync(join(home, 'state_5.sqlite'))
    try {
      db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)')
      db.prepare('INSERT INTO threads VALUES (?, ?)').run(THREAD, leaf)
    } finally {
      db.close()
    }
    const find = () =>
      CODEX_CLI_CONVERSATIONS.transcriptImport!.findTranscript({
        providerSessionId: THREAD,
        store,
        launchEnv: {},
        workspaceCwd: home,
        strictErrors: true
      })
    expect(await find()).toBe(leaf)
    await rm(leaf)
    expect(await find()).toBe(ancestor)
    await writeFile(`${leaf}.zst`, 'compressed fixture')
    expect(await find()).toBe(`${leaf}.zst`)
    await rm(join(home, 'state_5.sqlite'))
    expect(await find()).toBe(ancestor)
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
