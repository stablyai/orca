import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AcpListingSession } from '../acp/discovery/acp-model-discovery-policy'
import { discardTraeListingSession } from './trae-listing-session-discard'

const SESSION = '01a23572-ff3e-7a52-8154-d71bd076d306'

function listing(accountHomePath: string): AcpListingSession {
  return {
    sessionId: SESSION,
    cwd: '/tmp/trae-listing',
    accountHomePath,
    runAgent: async () => ''
  }
}

it('removes the listing session and its artifacts under the account sessions root', async () => {
  const home = await mkdtemp(join(tmpdir(), 'trae-discard-'))
  const bucket = join(home, 'sessions', '2026', '12', '02')
  const file = join(bucket, `rollout-2026-12-02T14-30-59-${SESSION}.jsonl`)
  const artifacts = `${file}.artifacts`
  const outside = join(home, `rollout-2026-12-02T14-30-59-${SESSION}.jsonl`)
  await mkdir(bucket, { recursive: true })
  await mkdir(join(artifacts, 'tool-results'), { recursive: true })
  await writeFile(file, '{}\n')
  await writeFile(outside, '{}\n')
  await writeFile(join(artifacts, 'tool-results', 'output.txt'), 'output')
  try {
    await discardTraeListingSession(listing(home))
    await expect(stat(file)).rejects.toThrow()
    await expect(stat(artifacts)).rejects.toThrow()
    await expect(stat(outside)).resolves.toBeDefined()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('ignores a relative account home', async () => {
  await expect(discardTraeListingSession(listing('relative/home'))).resolves.toBeUndefined()
})
