import { runProcess } from '@orca/process-host'
import { errorMessage } from '#shared/errors/error-message'
import type { WorkerExternalEffect } from '#shared/orchestration/workers/worker-quota-recovery'
import type {
  ExternalEffectReconciler,
  ExternalEffectReconciliationResult
} from './worker-external-effect-reconcile'

const MAX_PENDING_CHANGES = 200
const COMMAND_TIMEOUT_MS = 15_000

export type CommandRunResult = {
  exitCode: number
  stdout: string
  stderr: string
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: { cwd: string; timeoutMs: number }
) => Promise<CommandRunResult>

export type PullRequestProbeInput = {
  worktreePath: string
  branch: string
  remote: string
  remoteUrl: string
  target?: string
  reference?: string
}

export type PullRequestProbe = (
  input: PullRequestProbeInput
) => Promise<ExternalEffectReconciliationResult>

export type WorktreeCheckpointFacts = {
  branch?: string
  headSha?: string
  dirty?: boolean
  pendingChanges: string[]
}

export const defaultCommandRunner: CommandRunner = async (command, args, options) => {
  try {
    const result = await runProcess({
      program: command,
      args: [...args],
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
      maxOutputBytes: 1024 * 1024
    })
    return {
      exitCode: result.timedOut ? 1 : (result.code ?? 1),
      stdout: result.stdout,
      stderr: result.stderr
    }
  } catch (error) {
    return { exitCode: 1, stdout: '', stderr: errorMessage(error) }
  }
}

/** Captures git branch, HEAD SHA, dirty state, and pending paths without blocking or throwing on folder workspaces. */
export async function captureWorktreeCheckpointFacts(
  worktreePath: string | null | undefined,
  runCommand: CommandRunner = defaultCommandRunner
): Promise<WorktreeCheckpointFacts> {
  if (!worktreePath) {
    return { pendingChanges: [] }
  }
  const [headResult, branchResult, statusResult] = await Promise.all([
    runCommand('git', ['rev-parse', 'HEAD'], { cwd: worktreePath, timeoutMs: COMMAND_TIMEOUT_MS }),
    runCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: worktreePath,
      timeoutMs: COMMAND_TIMEOUT_MS
    }),
    runCommand('git', ['status', '--porcelain=v1'], {
      cwd: worktreePath,
      timeoutMs: COMMAND_TIMEOUT_MS
    })
  ])
  if (headResult.exitCode !== 0 && branchResult.exitCode !== 0 && statusResult.exitCode !== 0) {
    return { pendingChanges: [] }
  }
  const headSha = headResult.exitCode === 0 ? headResult.stdout.trim() || undefined : undefined
  const rawBranch = branchResult.exitCode === 0 ? branchResult.stdout.trim() : ''
  const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : undefined
  const pendingChanges =
    statusResult.exitCode === 0
      ? statusResult.stdout
          .split(/\r?\n/)
          .map((line) => line.trimEnd())
          .filter((line) => line.length > 0)
          .slice(0, MAX_PENDING_CHANGES)
      : []
  const dirty = statusResult.exitCode === 0 ? pendingChanges.length > 0 : undefined
  return {
    ...(branch ? { branch } : {}),
    ...(headSha ? { headSha } : {}),
    ...(dirty !== undefined ? { dirty } : {}),
    pendingChanges
  }
}

function parseRemoteAndBranch(
  target: string | undefined,
  currentBranch: string | undefined
): { remote: string; branch: string } | null {
  const trimmed = target?.trim()
  if (trimmed) {
    const refPart = trimmed.includes('#') ? trimmed.split('#').at(-1)!.trim() : trimmed
    const slash = refPart.indexOf('/')
    if (slash > 0 && slash < refPart.length - 1) {
      return {
        remote: refPart.slice(0, slash),
        branch: refPart.slice(slash + 1).replace(/^refs\/heads\//, '')
      }
    }
    return { remote: 'origin', branch: refPart.replace(/^refs\/heads\//, '') }
  }
  if (currentBranch) {
    return { remote: 'origin', branch: currentBranch }
  }
  return null
}

function isGitHubRemoteUrl(remoteUrl: string): boolean {
  return /(?:^https?:\/\/(?:www\.)?github\.com\/|^git@github\.com:|^ssh:\/\/git@github\.com\/)/i.test(
    remoteUrl.trim()
  )
}

async function reconcileGitPush(
  effect: WorkerExternalEffect,
  worktreePath: string,
  runCommand: CommandRunner
): Promise<ExternalEffectReconciliationResult> {
  const [headRes, branchRes] = await Promise.all([
    runCommand('git', ['rev-parse', 'HEAD'], { cwd: worktreePath, timeoutMs: COMMAND_TIMEOUT_MS }),
    runCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: worktreePath,
      timeoutMs: COMMAND_TIMEOUT_MS
    })
  ])
  if (headRes.exitCode !== 0 || !headRes.stdout.trim()) {
    return {
      status: 'uncertain',
      note: `Unable to read local HEAD commit: ${headRes.stderr.trim() || 'git failed'}`
    }
  }
  const localSha = headRes.stdout.trim()
  const rawBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : ''
  const currentBranch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : undefined
  const ref = parseRemoteAndBranch(effect.target, currentBranch)
  if (!ref) {
    return {
      status: 'uncertain',
      note: 'Cannot determine target remote branch for git push reconciliation.'
    }
  }

  const expectedSha = effect.reference?.trim() || localSha
  const lsRemote = await runCommand('git', ['ls-remote', '--heads', ref.remote, ref.branch], {
    cwd: worktreePath,
    timeoutMs: COMMAND_TIMEOUT_MS
  })
  if (lsRemote.exitCode !== 0) {
    return {
      status: 'uncertain',
      note: `git ls-remote failed for ${ref.remote}/${ref.branch}: ${lsRemote.stderr.trim() || 'unreachable'}`
    }
  }
  const lines = lsRemote.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) {
    return {
      status: 'not_started',
      note: `Remote branch ${ref.remote}/${ref.branch} does not exist yet.`
    }
  }
  const match = lines[0].split(/\s+/)
  const remoteSha = match[0]
  if (!remoteSha) {
    return { status: 'uncertain', note: 'Malformed git ls-remote output.' }
  }
  if (remoteSha === expectedSha || remoteSha.startsWith(expectedSha)) {
    return {
      status: 'confirmed',
      reference: remoteSha,
      note: `Remote ${ref.remote}/${ref.branch} already points to ${remoteSha.slice(0, 12)}.`
    }
  }
  const ancestor = await runCommand(
    'git',
    ['merge-base', '--is-ancestor', remoteSha, expectedSha],
    { cwd: worktreePath, timeoutMs: COMMAND_TIMEOUT_MS }
  )
  if (ancestor.exitCode === 0) {
    return {
      status: 'not_started',
      reference: remoteSha,
      note: `Remote ${ref.remote}/${ref.branch} is still at ancestor ${remoteSha.slice(0, 12)}.`
    }
  }
  return {
    status: 'uncertain',
    reference: remoteSha,
    note: `Remote ${ref.remote}/${ref.branch} (${remoteSha.slice(0, 12)}) diverged from ${expectedSha.slice(0, 12)}.`
  }
}

async function defaultGitHubPullRequestProbe(
  input: PullRequestProbeInput,
  runCommand: CommandRunner
): Promise<ExternalEffectReconciliationResult> {
  if (!isGitHubRemoteUrl(input.remoteUrl)) {
    return {
      status: 'uncertain',
      note: 'Automatic PR reconciliation supports GitHub remotes or an injected provider probe.'
    }
  }
  const prList = await runCommand(
    'gh',
    [
      'pr',
      'list',
      '--head',
      input.branch,
      '--state',
      'all',
      '--json',
      'number,url,state,isDraft',
      '--limit',
      '5'
    ],
    { cwd: input.worktreePath, timeoutMs: COMMAND_TIMEOUT_MS }
  )
  if (prList.exitCode !== 0) {
    return {
      status: 'uncertain',
      note: `PR query failed for branch ${input.branch}: ${prList.stderr.trim() || 'gh failed'}`
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(prList.stdout)
  } catch {
    return { status: 'uncertain', note: 'PR query returned invalid JSON.' }
  }
  if (!Array.isArray(parsed)) {
    return { status: 'uncertain', note: 'PR query returned unexpected payload shape.' }
  }
  if (parsed.length === 0) {
    return {
      status: 'not_started',
      note: `No pull request found for branch ${input.branch}.`
    }
  }
  if (parsed.length > 1) {
    return {
      status: 'uncertain',
      note: `Multiple pull requests (${parsed.length}) matched branch ${input.branch}.`
    }
  }
  const pr: unknown = parsed[0]
  if (typeof pr !== 'object' || pr === null || !('url' in pr) || typeof pr.url !== 'string') {
    return { status: 'uncertain', note: 'PR query entry missing URL.' }
  }
  const number = 'number' in pr && typeof pr.number === 'number' ? pr.number : '?'
  const state = 'state' in pr && typeof pr.state === 'string' ? pr.state : 'OPEN'
  const isDraft = 'isDraft' in pr && pr.isDraft === true
  const stateLabel = isDraft ? `${state} (draft)` : state
  return {
    status: 'confirmed',
    reference: pr.url,
    note: `Existing PR #${number} found (${stateLabel}).`
  }
}

async function reconcilePullRequest(
  effect: WorkerExternalEffect,
  worktreePath: string,
  runCommand: CommandRunner,
  probePullRequest: PullRequestProbe | undefined
): Promise<ExternalEffectReconciliationResult> {
  const branchRes = await runCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: worktreePath,
    timeoutMs: COMMAND_TIMEOUT_MS
  })
  const rawBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : ''
  const currentBranch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : undefined
  const ref = parseRemoteAndBranch(effect.target, currentBranch)
  if (!ref) {
    return {
      status: 'uncertain',
      note: 'Cannot determine branch for pull request reconciliation.'
    }
  }
  const remoteUrlRes = await runCommand('git', ['remote', 'get-url', ref.remote], {
    cwd: worktreePath,
    timeoutMs: COMMAND_TIMEOUT_MS
  })
  const remoteUrl = remoteUrlRes.exitCode === 0 ? remoteUrlRes.stdout.trim() : ''
  const probeInput: PullRequestProbeInput = {
    worktreePath,
    branch: ref.branch,
    remote: ref.remote,
    remoteUrl,
    ...(effect.target ? { target: effect.target } : {}),
    ...(effect.reference ? { reference: effect.reference } : {})
  }
  if (probePullRequest) {
    return await probePullRequest(probeInput)
  }
  if (!remoteUrl) {
    return {
      status: 'uncertain',
      note: `Unable to read remote URL for ${ref.remote}: ${remoteUrlRes.stderr.trim() || 'missing remote'}`
    }
  }
  return await defaultGitHubPullRequestProbe(probeInput, runCommand)
}

export function createDefaultExternalEffectReconciler(options: {
  resolveWorktreePath: (worktreeId: string | null) => Promise<string | null>
  runCommand?: CommandRunner
  probePullRequest?: PullRequestProbe
}): ExternalEffectReconciler {
  const runCommand = options.runCommand ?? defaultCommandRunner
  return async (effect, context) => {
    if (effect.kind !== 'git_push' && effect.kind !== 'pull_request') {
      return {
        status: 'uncertain',
        note: `Automatic reconciliation is unavailable for external effect kind ${effect.kind}.`
      }
    }
    const worktreePath = await options.resolveWorktreePath(context.worktreeId)
    if (!worktreePath) {
      return {
        status: 'uncertain',
        note: `Worktree path unavailable for ${effect.kind} reconciliation.`
      }
    }
    return effect.kind === 'git_push'
      ? await reconcileGitPush(effect, worktreePath, runCommand)
      : await reconcilePullRequest(effect, worktreePath, runCommand, options.probePullRequest)
  }
}
