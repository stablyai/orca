import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CODEX_CLI_CONVERSATIONS } from './codex-cli-conversations'

const thread = '01a1873b-dd61-7641-926c-60dddd810887'
const plain = `rollout-2026-10-29T16-06-51-${thread}.jsonl`

describe('finding a Codex rollout to import', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-import-'))
    // Other homes are searched for a newer plain copy, so none may be this machine's.
    vi.stubEnv('HOME', join(root, 'user'))
    vi.stubEnv('USERPROFILE', join(root, 'user'))
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  async function rollout(home: string, name: string, modified = 1_000): Promise<string> {
    const path = join(home, 'sessions', '2026', '10', '29', name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '{}\n')
    await utimes(path, modified, modified)
    return path
  }

  const found = (home: string) =>
    CODEX_CLI_CONVERSATIONS.transcriptImport!.findTranscript({
      providerSessionId: thread,
      store: join(home, 'sessions'),
      launchEnv: {},
      workspaceCwd: root,
      strictErrors: true
    })

  it('finds a rollout Codex compressed, and the plain one once Codex decompresses it', async () => {
    const home = join(root, 'home')
    const compressed = await rollout(home, `${plain}.zst`)
    expect(await found(home)).toBe(compressed)
    // Codex appends to the plain form and reads it first while both exist.
    const current = await rollout(home, plain)
    expect(await found(home)).toBe(current)
  })

  it('skips a compressed copy another home has since added turns to', async () => {
    const left = join(root, 'left')
    const moved = join(root, 'user', '.codex')
    const compressed = await rollout(left, `${plain}.zst`, 2_000)
    await rollout(moved, plain, 1_000)
    expect(await found(left)).toBe(compressed)
    const current = await rollout(moved, plain, 3_000)
    expect(await found(left)).toBeNull()
    expect(await found(moved)).toBe(current)
  })

  it('ignores compressed copies in the legacy shared home', async () => {
    const legacy = join(root, 'user-data', 'codex-runtime-home', 'home')
    await rollout(legacy, `${plain}.zst`)
    expect(await found(legacy)).toBeNull()
  })
})
