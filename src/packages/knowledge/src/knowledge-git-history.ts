import type { KnowledgeBlobReference } from '../../../shared/knowledge/knowledge-attachment'
import { runProcess } from '@orca/process-host'
import { copyFile, lstat, mkdtemp, open, readFile, realpath, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  knowledgePublicationSchema,
  type KnowledgePublication
} from '../../../shared/knowledge/knowledge-publication'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { knowledgeDigest } from './knowledge-record-codec'
import { syncDirectory } from '../../../main/filesystem/durable-file-write'

type GitRun = (
  args: string[],
  input?: string | Buffer,
  extra?: NodeJS.ProcessEnv,
  optional?: boolean
) => Promise<string>

function entries(raw: string): Map<string, string> {
  return new Map(
    raw
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const tab = line.indexOf('\t')
        const fields = line.slice(0, tab).split(' ')
        return [line.slice(tab + 1), `${fields[0]} ${fields[1] === 'blob' ? fields[2] : fields[1]}`]
      })
  )
}

async function syncWorkingIndex(
  git: GitRun,
  gitDir: string,
  scratch: string,
  parent: string,
  commit: string,
  additions: Map<string, string>
): Promise<void> {
  if ((await git(['rev-parse', '--verify', 'HEAD'])) !== commit) {
    return
  }
  const path = join(gitDir, 'index')
  const lock = `${path}.lock`
  const handle = await open(lock, 'wx', 0o600)
  let installed = false
  try {
    const temporary = join(scratch, 'working-index')
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
        throw new Error('Unsafe Knowledge Git index')
      }
      await copyFile(path, temporary)
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      await git(['read-tree', '--empty'], undefined, { GIT_INDEX_FILE: temporary })
    }
    const staged = entries(
      await git(['ls-files', '--stage', '-z'], undefined, { GIT_INDEX_FILE: temporary })
    )
    const before = parent
      ? entries(await git(['ls-tree', '-r', '-z', parent]))
      : new Map<string, string>()
    const updates = [...additions]
      .filter(([path]) => staged.get(path) === before.get(path))
      .map(([path, oid]) => `${oid}\t${path}`)
    if (updates.length) {
      await git(['update-index', '--add', '--index-info'], `${updates.join('\n')}\n`, {
        GIT_INDEX_FILE: temporary
      })
    }
    await handle.writeFile(await readFile(temporary))
    await handle.sync()
    await rename(lock, path)
    installed = true
    await syncDirectory(gitDir)
  } finally {
    await handle.close()
    if (!installed) {
      await rm(lock, { force: true })
    }
  }
}

export async function checkpointKnowledgeGit(
  root: string,
  value: KnowledgePublication,
  at: string,
  signal?: AbortSignal,
  readUpload?: (ref: KnowledgeBlobReference) => Buffer
): Promise<string> {
  const plan = knowledgePublicationSchema.parse(value)
  const prefix =
    plan.scope.visibility === 'private' ? 'private/' : `conversations/${plan.scope.sessionId}/`
  for (const change of plan.changes) {
    if (
      change.path !== 'vault.json' &&
      (!change.path.startsWith(prefix) ||
        [...change.path].some((char) => char.charCodeAt(0) < 32) ||
        change.path.includes('\\') ||
        change.path
          .split('/')
          .some(
            (part) =>
              !part || ['.git', '.knowledge-history', '..', '.'].includes(part.toLowerCase())
          ))
    ) {
      throw new Error('Unsafe Knowledge Git content path')
    }
  }
  const info = await lstat(root)
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(root)) !== root) {
    throw new Error('Knowledge Git root is not a real directory')
  }
  const gitDir = join(root, '.git')
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_'))
  )
  const git: GitRun = async (args, input, extra, optional) => {
    signal?.throwIfAborted()
    const result = await runProcess({
      program: 'git',
      cwd: root,
      args: [
        '--no-pager',
        '-c',
        'core.hooksPath=',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.splitIndex=false',
        '-c',
        'core.sparseCheckout=false',
        '-c',
        'gc.auto=0',
        '-c',
        'maintenance.auto=false',
        '-c',
        'commit.gpgsign=false',
        `--git-dir=${gitDir}`,
        `--work-tree=${root}`,
        ...args
      ],
      env: {
        ...environment,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        ...extra
      },
      input,
      timeoutMs: 30_000,
      maxOutputBytes: 16 * 1024 * 1024,
      signal
    })
    if (result.timedOut || result.outputTruncated || signal?.aborted) {
      throw new Error('Knowledge Git checkpoint did not finish; retry the saved publication')
    }
    if (result.code !== 0) {
      if (optional) {
        return ''
      }
      throw new Error('Knowledge Git checkpoint failed; check repository permissions and locks')
    }
    return result.stdout.trimEnd()
  }
  try {
    await lstat(gitDir)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    await git(['init', '--quiet', '--template='])
    await git(['symbolic-ref', 'HEAD', 'refs/heads/main'])
  }
  const gitInfo = await lstat(gitDir)
  if (!gitInfo.isDirectory() || gitInfo.isSymbolicLink() || (await realpath(gitDir)) !== gitDir) {
    throw new Error('Knowledge Git requires a repository directory at the selected folder')
  }
  for (const name of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply'
  ]) {
    try {
      await lstat(join(gitDir, name))
      throw new Error('Knowledge Git is waiting for the active merge or rebase to finish')
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  if (await git(['ls-files', '--unmerged'])) {
    throw new Error('Knowledge Git is waiting for unresolved index conflicts')
  }
  const token = knowledgeDigest(`${plan.before.vaultId}:${plan.requestId}:${plan.payloadHash}`)
  const ref = `refs/knowledge/checkpoints/${token}`
  let commit = await git(['rev-parse', '--verify', '--quiet', ref], undefined, undefined, true)
  const scratch = await mkdtemp(join(gitDir, 'knowledge-index-'))
  try {
    const changes = plan.changes.filter(
      (change) =>
        change.path !== 'vault.json' &&
        !/\.(?:png|jpe?g|gif|webp|svg|mp[34]|mov|wav|ogg|flac)$/i.test(change.path) &&
        (change.blob?.size ?? Buffer.byteLength(change.bytesBase64, 'base64')) < 100 * 1024 * 1024
    )
    const additions = new Map<string, string>()
    let parent: string
    if (commit) {
      parent = await git(
        ['rev-parse', '--verify', '--quiet', `${commit}^`],
        undefined,
        undefined,
        true
      )
      const committed = entries(await git(['ls-tree', '-r', '-z', commit]))
      for (const change of changes) {
        const entry = committed.get(change.path)
        if (entry) {
          additions.set(change.path, entry)
        }
      }
    } else {
      const branch = await git(['symbolic-ref', '--quiet', 'HEAD'])
      if (!branch.startsWith('refs/heads/')) {
        throw new Error('Knowledge Git is waiting for an attached branch')
      }
      parent = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], undefined, undefined, true)
      const index = join(scratch, 'commit-index')
      await git(['read-tree', parent || '--empty'], undefined, { GIT_INDEX_FILE: index })
      await git(['update-index', '--force-remove', '--', 'vault.json'], undefined, {
        GIT_INDEX_FILE: index
      })
      for (const change of changes) {
        const oid = await git(
          ['hash-object', '-w', '--no-filters', '--stdin'],
          change.blob
            ? (() => {
                if (!readUpload) {
                  throw new Error('Knowledge upload snapshot journal is unavailable')
                }
                return readUpload(change.blob)
              })()
            : Buffer.from(change.bytesBase64, 'base64')
        )
        additions.set(change.path, `100644 ${oid}`)
      }
      if (additions.size) {
        await git(
          ['update-index', '--add', '--index-info'],
          `${[...additions].map(([path, oid]) => `${oid}\t${path}`).join('\n')}\n`,
          { GIT_INDEX_FILE: index }
        )
      }
      const tree = await git(['write-tree'], undefined, { GIT_INDEX_FILE: index })
      commit = await git(
        ['commit-tree', tree, ...(parent ? ['-p', parent] : [])],
        `Knowledge: ${plan.operation}\n\nKnowledge-Request: ${plan.requestId}\n`,
        {
          GIT_AUTHOR_NAME: 'Orca Knowledge',
          GIT_AUTHOR_EMAIL: 'knowledge@localhost',
          GIT_COMMITTER_NAME: 'Orca Knowledge',
          GIT_COMMITTER_EMAIL: 'knowledge@localhost',
          GIT_AUTHOR_DATE: at,
          GIT_COMMITTER_DATE: at
        }
      )
      await git(
        ['update-ref', '--stdin'],
        `update ${branch} ${commit} ${parent || '0'.repeat(commit.length)}\ncreate ${ref} ${commit}\n`
      )
    }
    await syncWorkingIndex(git, gitDir, scratch, parent, commit, additions)
    return commit
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
