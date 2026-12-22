import { z } from 'zod'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { gitOptionsForWorktree } from '../../git/command-runner/git-runtime-options'
import { getDefaultBaseRefAsync } from '../../git/refs/resolution/repo-default-base-ref'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  parseQuiboPullRequestUrl,
  type QuiboPullRequestRef,
  type QuiboTicketChanges
} from '../../../shared/quibo/ticket-changes'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { QuiboGetTicketChangesArgs } from '../../../shared/rpc-contract/quibo/control-room-params'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { resolveSourceControlBaseRef } from '../../../shared/source-control/decisions/source-control-base-ref-resolution'

const MAX_PATCH_BYTES = 64 * 1024 * 1024
const GH_TIMEOUT_MS = 30_000

type ReadyChanges = Extract<QuiboTicketChanges, { status: 'ready' }>
/** `readPatch` is separate: only the agent needs the text of the diff. */
export type TicketChangesRead =
  | { changes: ReadyChanges; readPatch: () => Promise<string> }
  | { changes: Exclude<QuiboTicketChanges, ReadyChanges>; readPatch: null }

const nothing = (reason: 'no-git' | 'no-branch' | 'no-base'): TicketChangesRead => ({
  changes: { status: 'nothing-to-compare', reason },
  readPatch: null
})

const unavailable = (error: unknown): TicketChangesRead => ({
  changes: { status: 'unavailable', error: error instanceof Error ? error.message : String(error) },
  readPatch: null
})

async function readWorkspace(
  runtime: OrcaRuntimeService,
  workspaceId: string
): Promise<TicketChangesRead> {
  const selector = `id:${workspaceId}`
  const { worktree, executionHostId } = await runtime.resolveRuntimeFileTarget(selector)
  const store = runtime.requireStore()
  const repo = worktree.repoId ? store.getRepo(worktree.repoId) : undefined
  if (!repo || isFolderRepo(repo)) {
    return nothing('no-git')
  }
  if (executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error('The workspace is on a computer this one cannot read.')
  }
  const gitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  const base = resolveSourceControlBaseRef({
    worktreeBaseRef: worktree.baseRef,
    repoBaseRef: repo.worktreeBaseRef,
    defaultBaseRef: await getDefaultBaseRefAsync(worktree.path, gitOptions)
  })
  if (!base) {
    return nothing('no-base')
  }
  const { summary, entries } = await runtime.getRuntimeGitBranchCompare(selector, base)
  const { mergeBase, headOid } = summary
  if (summary.status !== 'ready' || !mergeBase || !headOid) {
    throw new Error(summary.errorMessage ?? `Could not compare the branch with ${base}.`)
  }
  return {
    changes: {
      status: 'ready',
      source: 'workspace',
      base,
      headOid,
      files: entries.map(({ path, added, removed }) => ({
        path,
        added: added ?? null,
        removed: removed ?? null
      }))
    },
    readPatch: async () => {
      const { stdout } = await gitExecFileAsync(
        [
          '-c',
          'core.quotePath=false',
          'diff',
          '--patch',
          '-M',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          mergeBase,
          headOid
        ],
        { ...gitOptionsForWorktree(worktree.path, gitOptions), maxBuffer: MAX_PATCH_BYTES }
      )
      return stdout
    }
  }
}

const PullRequestHead = lazyZodSchema(() => z.object({ headOid: z.string(), base: z.string() }))
const PullRequestFile = lazyZodSchema(() =>
  z.object({
    path: z.string(),
    added: z.number(),
    removed: z.number(),
    patch: z.string().nullable()
  })
)
type PullRequestFile = z.infer<typeof PullRequestFile>

/** A pull request's files only change with its head, so a poll costs one request. */
const pullRequestFiles = new Map<string, { headOid: string; files: PullRequestFile[] }>()
const MAX_CACHED_PULL_REQUESTS = 20

async function ghJsonLines<T>(
  schema: { parse: (value: unknown) => T },
  path: string,
  jq: string,
  paginate = false
): Promise<T[]> {
  const { stdout } = await ghExecFileAsync(
    ['api', path, ...(paginate ? ['--paginate'] : []), '--jq', jq],
    {
      encoding: 'utf-8',
      host: 'github.com',
      idempotent: true,
      timeout: GH_TIMEOUT_MS,
      maxBuffer: MAX_PATCH_BYTES
    }
  )
  return stdout
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => schema.parse(JSON.parse(line)))
}

async function readPullRequest({
  owner,
  repo,
  number
}: QuiboPullRequestRef): Promise<TicketChangesRead> {
  const path = `repos/${owner}/${repo}/pulls/${number}`
  const [pull] = await ghJsonLines(PullRequestHead, path, '{headOid: .head.sha, base: .base.ref}')
  let known = pullRequestFiles.get(path)
  if (known?.headOid !== pull.headOid) {
    const files = await ghJsonLines(
      PullRequestFile,
      `${path}/files?per_page=100`,
      '.[] | {path: .filename, added: .additions, removed: .deletions, patch}',
      true
    )
    known = { headOid: pull.headOid, files }
    pullRequestFiles.delete(path)
    pullRequestFiles.set(path, known)
    if (pullRequestFiles.size > MAX_CACHED_PULL_REQUESTS) {
      pullRequestFiles.delete(pullRequestFiles.keys().next().value ?? '')
    }
  }
  const { files } = known
  return {
    changes: {
      status: 'ready',
      source: 'pull-request',
      base: pull.base,
      headOid: pull.headOid,
      files: files.map(({ path: file, added, removed }) => ({ path: file, added, removed }))
    },
    readPatch: async () =>
      files
        .map(
          (file) => `diff --git a/${file.path} b/${file.path}\n${file.patch ?? '(no text diff)'}\n`
        )
        .join('')
  }
}

/** The open workspace first: it can be ahead of the pull request. */
export async function readTicketChangesWithPatch(
  runtime: OrcaRuntimeService,
  { workspaceId, prUrl }: QuiboGetTicketChangesArgs
): Promise<TicketChangesRead> {
  const pullRequest = parseQuiboPullRequestUrl(prUrl)
  const local = workspaceId
    ? await readWorkspace(runtime, workspaceId).catch(unavailable)
    : nothing('no-branch')
  const useful = local.changes.status === 'ready' && local.changes.files.length > 0
  return pullRequest && !useful ? readPullRequest(pullRequest).catch(unavailable) : local
}
