import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as transcriptFs from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { readCodexRolloutSessionMetaId } from './codex-rollout-session-meta'

it('reads complete metadata after a short initial read without a newline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-session-meta-'))
  const rollout = join(root, 'rollout.jsonl')
  const read = vi
    .spyOn(transcriptFs, 'readTranscriptSlice')
    .mockResolvedValueOnce(Buffer.from('{"type":"session_'))
  try {
    await writeFile(
      rollout,
      JSON.stringify({ type: 'session_meta', payload: { id: 'short-read' } })
    )
    await expect(readCodexRolloutSessionMetaId(rollout)).resolves.toBe('short-read')
  } finally {
    read.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
