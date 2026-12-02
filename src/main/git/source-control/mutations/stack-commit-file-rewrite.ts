import type {
  StackCommitFileRewriteRequest,
  StackCommitFileRewriteResult
} from '../../../../shared/git/history/stack-commit-edit-types'
import {
  readGitCommandFailureStderr,
  readGitCommandFailureText
} from '../../../../shared/git/commands/git-command-failure-text'
import { runWithGitWorktreeOperationLock } from '../../../../shared/git/worktrees/git-worktree-operation-lock'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { newOrcaRebaseReflogAction } from '../../remotes/orca-rebase-reflog'
import { runWithGitReadCacheInvalidation } from '../git-read-cache-invalidation'
import { AUTOSTASH_REAPPLY_CONFLICT, detectConflictOperation } from './git-conflict-operation'
import {
  checkEditability,
  execIn,
  execOptions,
  gitPath,
  readParents,
  readTreeEntry,
  stackCommitEditBlockMessage,
  type Exec
} from './stack-commit-editability'

/** Rebuilds `treeOid` with the blob at `segments` replaced, returning the new root tree. */
async function replaceTreeBlob(
  exec: Exec,
  treeOid: string,
  segments: readonly string[],
  blob: { mode: string; oid: string }
): Promise<string> {
  const [name, ...rest] = segments
  const records = (await exec(['ls-tree', '-z', treeOid])).split('\0').filter(Boolean)
  let found = false
  const nextRecords = await Promise.all(
    records.map(async (record) => {
      const tab = record.indexOf('\t')
      if (record.slice(tab + 1) !== name) {
        return record
      }
      found = true
      const [mode, type, oid = ''] = record.slice(0, tab).split(' ')
      if (rest.length === 0) {
        return `${blob.mode} blob ${blob.oid}\t${name}`
      }
      if (type !== 'tree') {
        throw new Error(`${name} is not a directory in this commit.`)
      }
      return `${mode} tree ${await replaceTreeBlob(exec, oid, rest, blob)}\t${name}`
    })
  )
  if (!found) {
    throw new Error(`${name} does not exist in this commit.`)
  }
  return (await exec(['mktree', '-z'], { stdin: `${nextRecords.join('\0')}\0` })).trim()
}

/** Author identity and the verbatim message, so the replacement reads as the same commit. */
async function readCommitIdentity(
  exec: Exec,
  commitOid: string
): Promise<{ env: NodeJS.ProcessEnv; message: string }> {
  const raw = await exec(['cat-file', 'commit', commitOid])
  const split = raw.indexOf('\n\n')
  const headers = split === -1 ? raw : raw.slice(0, split)
  const message = split === -1 ? '' : raw.slice(split + 2)
  const author = /^author (.*) <(.*)> (\d+ [+-]\d{4})$/m.exec(headers)
  if (!author) {
    throw new Error('Could not read the commit author.')
  }
  return {
    env: {
      GIT_AUTHOR_NAME: author[1],
      GIT_AUTHOR_EMAIL: author[2],
      GIT_AUTHOR_DATE: author[3]
    },
    message
  }
}

function gitEnv(vars: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...vars }
  if (process.platform === 'win32') {
    addWslEnvKeys(env, Object.keys(vars))
  }
  return env
}

function isUpdateRefsUnsupported(error: unknown): boolean {
  return /(?:unknown|unrecognized) option.*update-refs/i.test(readGitCommandFailureText(error))
}

async function revList(exec: Exec, range: string): Promise<string[]> {
  return (await exec(['rev-list', '--reverse', range])).split('\n').filter(Boolean)
}

/**
 * Replaces one file in a commit of the current stack, then replays every later commit onto the
 * replacement with `rebase --onto` (autostashing local changes and moving stacked branches).
 * A later commit's conflict leaves the rebase stopped for the conflict UI to resolve.
 */
export async function rewriteStackCommitFile(
  worktreePath: string,
  request: StackCommitFileRewriteRequest,
  options: GitRuntimeOptions = {}
): Promise<StackCommitFileRewriteResult> {
  return runWithGitWorktreeOperationLock(worktreePath, options.signal, () =>
    runWithGitReadCacheInvalidation(async () => {
      const exec = execIn(worktreePath, options)
      const editability = await checkEditability(worktreePath, exec, request, options)
      if (!editability.editable) {
        throw new Error(stackCommitEditBlockMessage(editability.reason))
      }
      const { commitOid } = request
      const entry = await readTreeEntry(exec, commitOid, request.filePath)
      if (!entry) {
        throw new Error(stackCommitEditBlockMessage('unsupported-file'))
      }
      // Editors drop a leading BOM from their text; keep the blob's.
      const keepsBom =
        !request.content.startsWith('\uFEFF') &&
        (await exec(['cat-file', 'blob', entry.oid])).startsWith('\uFEFF')
      // Diffs show raw blob text (no textconv/eol filters), so store the edited text the same way.
      const blobOid = (
        await exec(['hash-object', '-w', '--no-filters', '--stdin'], {
          stdin: keepsBom ? `\uFEFF${request.content}` : request.content
        })
      ).trim()
      if (blobOid === entry.oid) {
        return { status: 'unchanged' }
      }
      const rootTree = (await exec(['rev-parse', `${commitOid}^{tree}`])).trim()
      const tree = await replaceTreeBlob(exec, rootTree, gitPath(request.filePath).split('/'), {
        mode: entry.mode,
        oid: blobOid
      })
      const parents = await readParents(exec, commitOid)
      const identity = await readCommitIdentity(exec, commitOid)
      const replacementOid = (
        await exec(['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent])], {
          stdin: identity.message,
          env: gitEnv(identity.env)
        })
      ).trim()

      const oldHead = (await exec(['rev-parse', 'HEAD'])).trim()
      const rebaseEnv = gitEnv({ GIT_REFLOG_ACTION: newOrcaRebaseReflogAction() })
      const rebase = async (updateRefs: boolean): Promise<string> => {
        const { stdout, stderr } = await gitExecFileAsync(
          [
            'rebase',
            '--autostash',
            ...(updateRefs ? ['--update-refs'] : []),
            '--onto',
            replacementOid,
            commitOid
          ],
          { ...execOptions(worktreePath, options), env: rebaseEnv }
        )
        return `${stdout}\n${stderr}`
      }
      const parentOid = parents[0] ?? null
      let output: string
      try {
        output = await withLocalGitCapabilityCacheForExecution(
          { cwd: worktreePath, ...options },
          (capabilities) =>
            capabilities.runWithFallback(
              'rebase-update-refs',
              () => rebase(true),
              () => rebase(false),
              isUpdateRefsUnsupported
            )
        )
      } catch (error) {
        if ((await detectConflictOperation(worktreePath, options)) === 'rebase') {
          return {
            status: 'conflicted',
            commitOid: replacementOid,
            parentOid,
            rewrittenCommits: { [commitOid]: replacementOid },
            autostashConflict: false
          }
        }
        throw new Error(
          readGitCommandFailureStderr(error)?.trim() || 'Git could not replay the stack.',
          {
            cause: error
          }
        )
      }
      const newHead = (await exec(['rev-parse', 'HEAD'])).trim()
      const rewrittenCommits: Record<string, string> = { [commitOid]: replacementOid }
      const oldReplayed = await revList(exec, `${commitOid}..${oldHead}`)
      const newReplayed = await revList(exec, `${replacementOid}..${newHead}`)
      // A replayed commit that became empty is dropped, so positions only match when none were.
      if (oldReplayed.length === newReplayed.length) {
        oldReplayed.forEach((oid, index) => {
          rewrittenCommits[oid] = newReplayed[index]
        })
      }
      return {
        status: 'rewritten',
        commitOid: replacementOid,
        parentOid,
        rewrittenCommits,
        autostashConflict: AUTOSTASH_REAPPLY_CONFLICT.test(output)
      }
    })
  )
}
