import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { findReadableTranscriptCandidate } from '../native-chat/transcript-discovery/readable-transcript-candidate'
import { findVibeTranscript } from './vibe-transcript'

it('selects the first readable generation across accounts and preserves the first broken reference', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vibe-account-lookup-'))
  const homes = [join(root, 'preferred'), join(root, 'fallback')]
  const locate = () =>
    findReadableTranscriptCandidate(homes, (home) => findVibeTranscript(home, 'one'))
  const generation = '0000000000000001'
  try {
    const sessions = homes.map((home) => join(home, 'logs', 'session', 'unified', 'one'))
    for (const directory of sessions) {
      await mkdir(join(directory, 'generations', generation), { recursive: true })
      await writeFile(
        join(directory, 'CURRENT'),
        JSON.stringify({
          store_format: 'mistral.vibe.unified-session-store/v1',
          session_id: 'one',
          generation
        })
      )
    }
    const projections = sessions.map((directory) =>
      join(directory, 'generations', generation, 'projection-state.json')
    )
    await writeFile(
      projections[1],
      JSON.stringify({
        session_id: 'one',
        snapshot: { session: { id: 'one' } },
        session_api: { agent_config: { workdir: root } }
      })
    )
    expect(await locate()).toBe(join(sessions[1], 'CURRENT'))
    await writeFile(projections[1], '{}')
    await expect(locate()).rejects.toMatchObject({
      cause: { code: 'ENOENT', path: projections[0] }
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
