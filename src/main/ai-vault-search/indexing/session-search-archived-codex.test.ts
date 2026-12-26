import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { jsonLines } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../ai-vault/session-scanner'
import { discoverSessionSearchCandidates } from '../discovery/session-search-scan-roots'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'

const ID = '019f0000-1111-7222-8333-444444444444'
const NAME = `rollout-2026-05-01T10-00-00-${ID}.jsonl`

async function writeRollout(path: string): Promise<string> {
  const text = `${jsonLines([
    { type: 'session_meta', payload: { id: ID, cwd: '/repo/app' } },
    {
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: 'archived question' }
    }
  ])}\n`
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, path.endsWith('.zst') ? zstdCompressSync(Buffer.from(text)) : text)
  return path
}

it.each([
  ['', '.zst'],
  ['.zst', '']
])(
  'searches an archived Codex chat until a live copy replaces it (live%s, archived%s)',
  async (liveSuffix, archivedSuffix) => {
    const harness = await openSessionSearchIndexerHarness('orca-search-archived-codex')
    try {
      const codexHome = join(harness.root, 'codex')
      const accountHome = join(harness.root, 'codex-accounts', 'a', 'home')
      const roots = {
        ...harness.roots,
        codexSessionsDir: join(codexHome, 'sessions'),
        defaultCodexHomeDir: codexHome,
        additionalCodexSessionsDirs: [join(accountHome, 'sessions')]
      }
      const searched = async () =>
        (await discoverSessionSearchCandidates(roots, { limitPerAgent: 10 })).candidates.map(
          (candidate) => candidate.file.path
        )

      const archived = await writeRollout(
        join(codexHome, 'archived_sessions', NAME + archivedSuffix)
      )
      expect(await searched()).toEqual([archived])
      expect((await scanAiVaultSessions(roots)).sessions).toEqual([])

      const live = await writeRollout(
        join(accountHome, 'sessions', '2026', '05', '01', NAME + liveSuffix)
      )
      expect(await searched()).toEqual([live])
    } finally {
      await harness.cleanup()
    }
  }
)
