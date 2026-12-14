import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  claimNextArchiveTurn,
  getSessionArchiveDispatch,
  noteArchiveTurnPacked
} from '../../db/session-archive/session-archive-records'
import { OrchestrationError } from '../../orchestration-error'
import { MAX_BUNDLE_BYTES } from './session-archive-bundle'
import { SECRET_GLOBS, SNAPSHOT_IDENTITY, git } from './session-archive-git'
import {
  SESSION_ARCHIVE_BUNDLE_FILE,
  SESSION_ARCHIVE_MANIFEST_FILE,
  SESSION_ARCHIVE_MANIFEST_VERSION,
  type SessionArchiveManifest
} from './session-archive-manifest'
import { refuseForeignTurn } from './session-archive-restore'
import {
  abandonTurn,
  beginTurn,
  checksumTurnFiles,
  commitTurn,
  dispatchArchiveDir,
  openSessionArchiveRoot,
  readLatestTurn
} from './session-archive-store'

const FOLDER_REF = 'refs/orca/folder'

/** A throwaway repository over the folder: the folder itself is never touched or made a repo. */
async function withScratchRepo<T>(workTree: string, run: (env: NodeJS.ProcessEnv) => Promise<T>) {
  const gitDir = await mkdtemp(join(tmpdir(), 'orca-folder-move-'))
  const env = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: workTree }
  try {
    await git(workTree, ['init', '-q', '--bare', gitDir])
    // Files travel byte for byte, whatever this host's line-ending settings say.
    await git(workTree, ['config', 'core.autocrlf', 'false'], env)
    await git(workTree, ['config', 'core.bare', 'false'], env)
    return await run(env)
  } finally {
    await rm(gitDir, { recursive: true, force: true })
  }
}

/**
 * Packs a plain folder's files as one archived turn of a workspace move: every file but the ones
 * its .gitignore files ignore and the secret-looking ones, which stay here as a chat move leaves
 * them. The folder must not be a git repository; that moves as a project.
 */
export async function archiveFolderTurn(input: {
  db: OrchestrationDb
  userDataPath: string
  dispatchId: string
  folderPath: string
}): Promise<{ dir: string; manifest: SessionArchiveManifest }> {
  const record = getSessionArchiveDispatch(input.db, input.dispatchId)
  if (!record || record.state !== 'active') {
    throw new Error(`Dispatch ${input.dispatchId} is not an open workspace move.`)
  }
  const archiveRoot = await openSessionArchiveRoot(input.userDataPath)
  const dispatchDir = dispatchArchiveDir(archiveRoot, record.task_id, input.dispatchId)
  const staging = await beginTurn(dispatchDir)
  try {
    const packed = await withScratchRepo(input.folderPath, async (env) => {
      const secrets = SECRET_GLOBS.map((glob) => `:(exclude,glob)${glob}`)
      await git(input.folderPath, ['add', '-A', '--', '.', ...secrets], env)
      const tree = await git(input.folderPath, ['write-tree'], env)
      const head = await git(input.folderPath, ['commit-tree', tree, '-m', 'Orca folder move'], {
        ...env,
        ...SNAPSHOT_IDENTITY
      })
      await git(input.folderPath, ['update-ref', FOLDER_REF, head], env)
      const bundle = join(staging, SESSION_ARCHIVE_BUNDLE_FILE)
      await git(input.folderPath, ['bundle', 'create', '-q', bundle, FOLDER_REF], env)
      if ((await stat(bundle)).size > MAX_BUNDLE_BYTES) {
        throw new Error('The folder is larger than a workspace move carries.')
      }
      // What add left out though no .gitignore ignores it: the secret-looking files.
      const left = await git(
        input.folderPath,
        ['ls-files', '--others', '--exclude-standard', '-z'],
        env
      )
      return { head, tree, excluded: left.split('\0').filter(Boolean) }
    })
    const turn = claimNextArchiveTurn(input.db, input.dispatchId)
    if (turn === null) {
      throw new Error(`Dispatch ${input.dispatchId} was settled while its folder was packed.`)
    }
    const manifest: SessionArchiveManifest = {
      version: SESSION_ARCHIVE_MANIFEST_VERSION,
      rootId: archiveRoot.rootId,
      taskId: record.task_id,
      dispatchId: input.dispatchId,
      generation: record.generation,
      turn,
      packedAt: new Date().toISOString(),
      launch: { agent: 'none', model: null, effort: null, accountRef: null },
      providerSessionId: null,
      providerSessionKey: null,
      workspace: 'folder',
      cwd: input.folderPath,
      repoSelector: null,
      repo: {
        branch: null,
        head: packed.head,
        base: { ref: null, sha: null },
        snapshot: null,
        tree: packed.tree,
        bundled: true,
        excluded: packed.excluded,
        uncarried: []
      },
      transcript: null,
      unsentMail: [],
      files: await checksumTurnFiles(staging)
    }
    await writeFile(join(staging, SESSION_ARCHIVE_MANIFEST_FILE), JSON.stringify(manifest), {
      mode: 0o600
    })
    const dir = await commitTurn(dispatchDir, staging, turn)
    noteArchiveTurnPacked(input.db, input.dispatchId, null)
    return { dir, manifest }
  } catch (error) {
    await abandonTurn(staging).catch(() => undefined)
    throw error
  }
}

/** Lays an archived folder's files into `destination`, which must be missing or empty. */
export async function restoreFolderArchive(args: {
  userDataPath: string
  taskId: string
  dispatchId: string
  generation: number
  destination: string
}): Promise<SessionArchiveManifest> {
  const root = await openSessionArchiveRoot(args.userDataPath)
  const latest = await readLatestTurn(dispatchArchiveDir(root, args.taskId, args.dispatchId))
  if (!latest || latest.manifest.workspace !== 'folder') {
    throw new OrchestrationError(
      'session_archive_missing',
      `No archived folder of Dispatch ${args.dispatchId} is on this host. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  refuseForeignTurn(latest.manifest, args)
  const existing = await readdir(args.destination).catch(() => null)
  if (existing && existing.length > 0) {
    throw new OrchestrationError(
      'invalid_argument',
      `${args.destination} already holds files; the folder is not copied over them. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  await mkdir(args.destination, { recursive: true })
  const bundle = join(latest.dir, SESSION_ARCHIVE_BUNDLE_FILE)
  const { head } = latest.manifest.repo
  await withScratchRepo(args.destination, async (env) => {
    await git(
      args.destination,
      ['fetch', '-q', '--no-tags', bundle, `${FOLDER_REF}:${FOLDER_REF}`],
      env
    )
    await git(args.destination, ['read-tree', '-u', '--reset', '--end-of-options', head], env)
  })
  return latest.manifest
}
