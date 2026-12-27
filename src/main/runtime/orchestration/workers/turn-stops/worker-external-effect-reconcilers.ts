import { runProcess } from '@orca/process-host'
import { errorMessage } from '#shared/errors/error-message'
import type { WorkerExternalEffect } from '#shared/orchestration/workers/worker-quota-recovery'
import type {
  ExternalEffectReconciler,
  ExternalEffectReconciliationResult
} from './worker-external-effect-reconcile'
import {
  parseGitTarget,
  reconcilePullRequest,
  resolvePushRemoteUrl,
  type CommandRunner,
  type PullRequestProbe
} from './worker-github-pr-reconcile'

export type { CommandRunner, PullRequestProbe } from './worker-github-pr-reconcile'

const MAX_PENDING_CHANGES = 200
const COMMAND_TIMEOUT_MS = 15_000
const FULL_SHA_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const HEX_SHA_PREFIX_PATTERN = /^[0-9a-f]{7,64}$/i

export type WorktreeCheckpointFacts = {
  branch?: string
  headSha?: string
  dirty?: boolean
  pendingChanges: string[]
  trackingUpstream?: string
  unregisteredEffects?: WorkerExternalEffect[]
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

/** Captures git branch, HEAD SHA, dirty state, pending paths, and tracking upstream safely. */
export async function captureWorktreeCheckpointFacts(
  worktreePath: string | null | undefined,
  runCommand: CommandRunner = defaultCommandRunner,
  now = Date.now()
): Promise<WorktreeCheckpointFacts> {
  if (!worktreePath) {
    return { pendingChanges: [] }
  }
  const [headResult, branchResult, statusResult, upstreamResult] = await Promise.all([
    runCommand('git', ['rev-parse', 'HEAD'], { cwd: worktreePath, timeoutMs: COMMAND_TIMEOUT_MS }),
    runCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: worktreePath,
      timeoutMs: COMMAND_TIMEOUT_MS
    }),
    runCommand('git', ['status', '--porcelain=v1'], {
      cwd: worktreePath,
      timeoutMs: COMMAND_TIMEOUT_MS
    }),
    runCommand('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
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
  const trackingUpstream =
    upstreamResult.exitCode === 0 ? upstreamResult.stdout.trim() || undefined : undefined
  const unregisteredEffects: WorkerExternalEffect[] = []
  if (trackingUpstream && headSha) {
    const upstreamShaRes = await runCommand('git', ['rev-parse', trackingUpstream], {
      cwd: worktreePath,
      timeoutMs: COMMAND_TIMEOUT_MS
    })
    const upstreamSha = upstreamShaRes.exitCode === 0 ? upstreamShaRes.stdout.trim() : ''
    if (upstreamSha && upstreamSha !== headSha) {
      unregisteredEffects.push({
        kind: 'git_push',
        target: trackingUpstream,
        status: 'uncertain',
        reference: headSha,
        note: `Local HEAD (${headSha.slice(0, 12)}) differs from tracking ref ${trackingUpstream} (${upstreamSha.slice(0, 12)}); verify push state before retrying.`,
        observedAt: new Date(now).toISOString()
      })
    } else if (upstreamSha && upstreamSha === headSha) {
      unregisteredEffects.push({
        kind: 'git_push',
        target: trackingUpstream,
        status: 'confirmed',
        reference: headSha,
        note: `Local HEAD already matches tracking ref ${trackingUpstream}.`,
        observedAt: new Date(now).toISOString()
      })
    }
  }
  return {
    ...(branch ? { branch } : {}),
    ...(headSha ? { headSha } : {}),
    ...(dirty !== undefined ? { dirty } : {}),
    pendingChanges,
    ...(trackingUpstream ? { trackingUpstream } : {}),
    ...(unregisteredEffects.length > 0 ? { unregisteredEffects } : {})
  }
}

async function resolveFullExpectedSha(
  rawRef: string | undefined,
  localSha: string,
  worktreePath: string,
  runCommand: CommandRunner
): Promise<string | null> {
  const candidate = rawRef?.trim() || localSha
  if (FULL_SHA_PATTERN.test(candidate)) {
    return candidate.toLowerCase()
  }
  if (!HEX_SHA_PREFIX_PATTERN.test(candidate)) {
    return null
  }
  const resolved = await runCommand('git', ['rev-parse', '--verify', `${candidate}^{commit}`], {
    cwd: worktreePath,
    timeoutMs: COMMAND_TIMEOUT_MS
  })
  const full = resolved.exitCode === 0 ? resolved.stdout.trim().toLowerCase() : ''
  return FULL_SHA_PATTERN.test(full) ? full : null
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
  const localSha = headRes.stdout.trim().toLowerCase()
  const rawBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : ''
  const currentBranch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : undefined
  const ref = parseGitTarget(effect.target, currentBranch)
  if (!ref || !ref.branch) {
    return {
      status: 'uncertain',
      note: 'Cannot determine target remote branch for git push reconciliation.'
    }
  }

  const pushUrl = await resolvePushRemoteUrl(ref.remote, worktreePath, runCommand)
  if (!pushUrl) {
    return { status: 'uncertain', note: `Remote ${ref.remote} has no readable push URL.` }
  }
  const expectedSha = await resolveFullExpectedSha(
    effect.reference,
    localSha,
    worktreePath,
    runCommand
  )
  if (!expectedSha) {
    return {
      status: 'uncertain',
      note: `Expected push commit reference ${effect.reference ?? '(missing)'} cannot be resolved to a full commit SHA.`
    }
  }

  const expectedFullRef = `refs/heads/${ref.branch}`
  const lsRemote = await runCommand('git', ['ls-remote', '--heads', pushUrl, expectedFullRef], {
    cwd: worktreePath,
    timeoutMs: COMMAND_TIMEOUT_MS
  })
  if (lsRemote.exitCode !== 0) {
    return {
      status: 'uncertain',
      note: `git ls-remote failed for ${ref.remote}/${ref.branch}: ${lsRemote.stderr.trim() || 'unreachable'}`
    }
  }
  const exactMatches = lsRemote.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(/\s+/))
    .filter((cols) => cols.length >= 2 && cols[1] === expectedFullRef)
  if (exactMatches.length === 0) {
    return {
      status: 'not_started',
      note: `Remote ref ${expectedFullRef} does not exist yet on ${ref.remote}.`
    }
  }
  if (exactMatches.length > 1) {
    return {
      status: 'uncertain',
      note: `Multiple remote refs matched ${expectedFullRef} on ${ref.remote}.`
    }
  }
  const remoteSha = exactMatches[0][0].toLowerCase()
  if (!FULL_SHA_PATTERN.test(remoteSha)) {
    return { status: 'uncertain', note: 'Malformed git ls-remote SHA output.' }
  }
  if (remoteSha === expectedSha) {
    return {
      status: 'confirmed',
      reference: remoteSha,
      note: `Remote ${expectedFullRef} already points to ${remoteSha.slice(0, 12)}.`
    }
  }
  const remoteBehind = await runCommand(
    'git',
    ['merge-base', '--is-ancestor', remoteSha, expectedSha],
    { cwd: worktreePath, timeoutMs: COMMAND_TIMEOUT_MS }
  )
  if (remoteBehind.exitCode === 0) {
    return {
      status: 'not_started',
      reference: remoteSha,
      note: `Remote ${expectedFullRef} is still at ancestor ${remoteSha.slice(0, 12)}.`
    }
  }
  if (remoteBehind.exitCode === 1) {
    const remoteAhead = await runCommand(
      'git',
      ['merge-base', '--is-ancestor', expectedSha, remoteSha],
      { cwd: worktreePath, timeoutMs: COMMAND_TIMEOUT_MS }
    )
    if (remoteAhead.exitCode === 0) {
      return {
        status: 'confirmed',
        reference: remoteSha,
        note: `Remote ${expectedFullRef} (${remoteSha.slice(0, 12)}) already contains ${expectedSha.slice(0, 12)}.`
      }
    }
  }
  return {
    status: 'uncertain',
    reference: remoteSha,
    note: `Remote ${expectedFullRef} (${remoteSha.slice(0, 12)}) diverged from or is unavailable relative to ${expectedSha.slice(0, 12)}.`
  }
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
