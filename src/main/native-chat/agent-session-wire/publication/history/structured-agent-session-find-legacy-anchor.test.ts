import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { resolveLegacyFindAnchor } from './structured-agent-session-find-legacy-anchor'

const { resolveFile } = vi.hoisted(() => ({ resolveFile: vi.fn() }))
vi.mock('../../../session-file-resolver', () => ({ resolveSessionFilePath: resolveFile }))

it('locates the second ID-less imported message by byte position even with identical text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-find-legacy-'))
  const file = join(directory, 'session.jsonl')
  const row = JSON.stringify({ type: 'user', message: { role: 'user', content: 'Same café' } })
  const prefix = `${row}\r\n\r\n`
  const historyOrigin = async () => ({
    providerHandle: { kind: 'claude' as const, sessionId: 'provider', leafUuid: null },
    raw: {
      version: 1,
      kind: 'legacy_import',
      providerHandle: { kind: 'claude', sessionId: 'provider', leafUuid: null },
      importedAt: 1
    }
  })
  try {
    await writeFile(file, `${prefix}${row}\n`)
    resolveFile.mockResolvedValue(file)
    expect(
      await resolveLegacyFindAnchor({ historyOrigin }, Buffer.byteLength(prefix), 'provider')
    ).toBe('legacy:claude:provider:%231')
    expect(
      await resolveLegacyFindAnchor({ historyOrigin }, Buffer.byteLength(prefix), 'another')
    ).toBeUndefined()
  } finally {
    resolveFile.mockReset()
    await rm(directory, { recursive: true, force: true })
  }
})
