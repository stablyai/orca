import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { cursorWorkspaceSlug } from '../../../../shared/agent-launch/cursor-workspace-slug'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'

async function writeWorkspaceRecord(storageDir: string, name: string, folder: string) {
  await mkdir(join(storageDir, name), { recursive: true })
  await writeFile(
    join(storageDir, name, 'workspace.json'),
    JSON.stringify({ folder: pathToFileURL(folder) })
  )
}

it('places transcript-only Cursor sessions from an unambiguous Desktop folder on each scan', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-cursor-'))
  try {
    const folder = join(home, 'work-app')
    const roots = {
      ...isolatedScanRoots(home),
      cursorProjectsDir: join(home, '.cursor', 'projects')
    }
    const parentId = '11111111-1111-4111-8111-111111111111'
    const childId = '22222222-2222-4222-8222-222222222222'
    const transcriptDir = join(
      roots.cursorProjectsDir,
      cursorWorkspaceSlug(folder),
      'agent-transcripts',
      parentId
    )
    const files = [
      join(transcriptDir, `${parentId}.jsonl`),
      join(transcriptDir, 'subagents', `${childId}.jsonl`)
    ]
    for (const file of files) {
      await writeJsonlFile(file, [{ role: 'user', message: { content: 'Cursor history test' } }])
    }
    const folderScan = { ...roots, scopePaths: [folder], scopeOnly: true }
    expect((await scanAiVaultSessions(roots)).sessions.map((session) => session.cwd)).toEqual([
      null,
      null
    ])
    expect((await scanAiVaultSessions(folderScan)).sessions).toEqual([])

    await mkdir(folder)
    await writeWorkspaceRecord(roots.cursorWorkspaceStorageDir, 'first', folder)
    // The second pass of each scan kind reuses the cached index.
    for (const options of [roots, folderScan, roots, folderScan]) {
      const { sessions } = await scanAiVaultSessions(options)
      expect(sessions.map((session) => session.cwd)).toEqual([folder, folder])
      expect(sessions.map((session) => session.filePath).sort()).toEqual([...files].sort())
    }

    // A deleted folder whose name collides with the bucket makes it ambiguous.
    const deletedFolder = join(home, 'work', 'app')
    await writeWorkspaceRecord(roots.cursorWorkspaceStorageDir, 'second', deletedFolder)
    expect((await scanAiVaultSessions(folderScan)).sessions).toEqual([])
    expect((await scanAiVaultSessions(roots)).sessions.map((session) => session.cwd)).toEqual([
      null,
      null
    ])

    const chat = join(home, '.cursor', 'chats', 'workspace-hash', parentId)
    await mkdir(chat, { recursive: true })
    await writeFile(join(chat, 'meta.json'), JSON.stringify({ cwd: deletedFolder }))
    const { sessions } = await scanAiVaultSessions(roots)
    expect(sessions.find((session) => session.sessionId === parentId)?.cwd).toBe(deletedFolder)
    expect(sessions.find((session) => session.sessionId === childId)?.cwd).toBeNull()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
