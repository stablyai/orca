import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { recordSessionArchiveDispatch } from '../../db/session-archive/session-archive-records'
import { archiveWorkerTurn } from './session-archive-writer'
import { archiveFolderTurn, restoreFolderArchive } from './workspace-folder-archive'

const roots: string[] = []
const dbs: OrchestrationDb[] = []

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-workspace-move-'))
  roots.push(dir)
  return dir
}

function movingDb(): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  recordSessionArchiveDispatch(db, 'ctx_acme', 'task_acme', 1, null)
  return db
}

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('workspace move archive', () => {
  it("copies a plain folder's files, leaving ignored and secret-looking ones behind", async () => {
    const root = scratch()
    const userDataPath = join(root, 'user-data')
    const folder = join(root, 'acme-web')
    write(join(folder, 'notes.txt'), 'draft\n')
    write(join(folder, 'src', 'index.ts'), 'export {}\n')
    write(join(folder, '.gitignore'), 'build/\n')
    write(join(folder, 'build', 'out.bin'), 'generated\n')
    write(join(folder, '.env'), 'TOKEN=secret\n')

    const packed = await archiveFolderTurn({
      db: movingDb(),
      userDataPath,
      dispatchId: 'ctx_acme',
      folderPath: folder
    })
    // The folder is never made a repository by the move.
    expect(existsSync(join(folder, '.git'))).toBe(false)
    expect(packed.manifest.workspace).toBe('folder')
    expect(packed.manifest.repo.excluded).toEqual(['.env'])

    const destination = join(root, 'build-box-1', 'acme-web')
    await restoreFolderArchive({
      userDataPath,
      taskId: 'task_acme',
      dispatchId: 'ctx_acme',
      generation: 1,
      destination
    })
    expect(readFileSync(join(destination, 'notes.txt'), 'utf8')).toBe('draft\n')
    expect(readFileSync(join(destination, 'src', 'index.ts'), 'utf8')).toBe('export {}\n')
    expect(readFileSync(join(destination, '.gitignore'), 'utf8')).toBe('build/\n')
    expect(existsSync(join(destination, 'build'))).toBe(false)
    expect(existsSync(join(destination, '.env'))).toBe(false)
    expect(existsSync(join(destination, '.git'))).toBe(false)
    // Never copied over files already there.
    await expect(
      restoreFolderArchive({
        userDataPath,
        taskId: 'task_acme',
        dispatchId: 'ctx_acme',
        generation: 1,
        destination
      })
    ).rejects.toThrow('already holds files')
  })

  it('archives a worktree with no chat: its uncommitted work and no conversation', async () => {
    const root = scratch()
    const worktree = join(root, 'acme-web')
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com'
    }
    const git = (...args: string[]) => execFileSync('git', args, { cwd: worktree, env })
    mkdirSync(worktree)
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'base')
    write(join(worktree, 'untracked.txt'), 'new\n')

    const archived = await archiveWorkerTurn({
      db: movingDb(),
      userDataPath: join(root, 'user-data'),
      roots: { claudeProjects: join(root, 'claude'), codexSessions: join(root, 'codex') },
      dispatchId: 'ctx_acme',
      worktreePath: worktree,
      baseBranch: null,
      repoSelector: 'name:acme-web',
      launch: { agent: 'none', model: null, effort: null, accountRef: null, agentArgs: null },
      session: null,
      unsentMail: [],
      stillAtFence: () => true
    })
    expect(archived.archived).toBe(true)
    if (!archived.archived) {
      return
    }
    expect(archived.manifest.transcript).toBeNull()
    expect(archived.manifest.providerSessionId).toBeNull()
    expect(archived.manifest.repo.snapshot).not.toBeNull()
  })
})
