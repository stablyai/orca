import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readPiSessionLastEntryId } from './rpc-session-file-tail'

it('does not select an entry outside the bounded session tail', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-pi-session-tail-'))
  try {
    const file = join(directory, 'session.jsonl')
    await writeFile(
      file,
      `{"type":"message","id":"outside-tail"}\n${`${'x'.repeat(1023)}\n`.repeat(8192)}`
    )
    expect(await readPiSessionLastEntryId(file)).toBeNull()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
