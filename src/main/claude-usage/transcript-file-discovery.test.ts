import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'

it('lists transcripts of linked project folders once', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-usage-links-')))
  const projects = join(root, 'projects')
  const synced = join(root, 'synced')
  const link = (target: string, name: string): Promise<void> =>
    symlink(target, join(projects, name), process.platform === 'win32' ? 'junction' : 'dir')
  try {
    await mkdir(join(projects, '-real'), { recursive: true })
    await mkdir(synced)
    await writeFile(join(projects, '-real', 'a.jsonl'), '')
    await writeFile(join(synced, 'b.jsonl'), '')
    await link(synced, '-linked')
    await link(synced, '-linked-again')
    await link(join(projects, '-real'), '-renamed')
    await link(projects, '-cycle')
    await link(join(root, 'missing'), '-broken')

    const files = await listClaudeTranscriptFiles([projects])

    expect(files.filter((path) => path.startsWith(root))).toEqual([
      join(projects, '-linked', 'b.jsonl'),
      join(projects, '-real', 'a.jsonl')
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
