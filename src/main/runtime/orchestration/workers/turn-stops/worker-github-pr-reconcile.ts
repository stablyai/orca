import type { WorkerExternalEffect } from '#shared/orchestration/workers/worker-quota-recovery'
import type { ExternalEffectReconciliationResult } from './worker-external-effect-reconcile'

const COMMAND_TIMEOUT_MS = 15_000
const FULL_SHA_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const PR_URL_PATTERN = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i
const REPO_BRANCH_PATTERN = /^([a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+)#(.+)$/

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
  repoSlug?: string
  headOwner?: string
  baseBranch?: string
  target?: string
  reference?: string
}

export type PullRequestProbe = (
  input: PullRequestProbeInput
) => Promise<ExternalEffectReconciliationResult>

export type ParsedGitTarget = {
  remote: string
  branch: string
  repoSlug?: string
  baseBranch?: string
  headOwner?: string
  prNumber?: number
}

function stripRefsHeads(branch: string): string {
  return branch.trim().replace(/^refs\/heads\//, '')
}

export function parseGitTarget(
  target: string | undefined,
  currentBranch: string | undefined
): ParsedGitTarget | null {
  const trimmed = target?.trim()
  if (trimmed) {
    const prUrlMatch = PR_URL_PATTERN.exec(trimmed)
    if (prUrlMatch) {
      return {
        remote: 'origin',
        branch: currentBranch ?? '',
        repoSlug: `${prUrlMatch[1]}/${prUrlMatch[2].replace(/\.git$/i, '')}`,
        prNumber: Number(prUrlMatch[3])
      }
    }
    const repoBranchMatch = REPO_BRANCH_PATTERN.exec(trimmed)
    if (repoBranchMatch) {
      const repoSlug = repoBranchMatch[1]
      const tail = repoBranchMatch[2].trim()
      const arrowParts = tail.split('<-')
      if (arrowParts.length === 2) {
        const baseBranch = stripRefsHeads(arrowParts[0])
        const headSpec = arrowParts[1].trim()
        const colonIdx = headSpec.indexOf(':')
        return {
          remote: 'origin',
          repoSlug,
          baseBranch: baseBranch || undefined,
          headOwner: colonIdx > 0 ? headSpec.slice(0, colonIdx) : undefined,
          branch: stripRefsHeads(colonIdx > 0 ? headSpec.slice(colonIdx + 1) : headSpec)
        }
      }
      const colonIdx = tail.indexOf(':')
      return {
        remote: 'origin',
        repoSlug,
        headOwner: colonIdx > 0 ? tail.slice(0, colonIdx) : undefined,
        branch: stripRefsHeads(colonIdx > 0 ? tail.slice(colonIdx + 1) : tail)
      }
    }
    const arrowParts = trimmed.split('->')
    const headPart = arrowParts[0].trim()
    const baseBranch = arrowParts.length === 2 ? stripRefsHeads(arrowParts[1]) : undefined
    const colonIdx = headPart.indexOf(':')
    if (colonIdx > 0 && !headPart.includes('://')) {
      return {
        remote: 'origin',
        headOwner: headPart.slice(0, colonIdx),
        branch: stripRefsHeads(headPart.slice(colonIdx + 1)),
        ...(baseBranch ? { baseBranch } : {})
      }
    }
    const slash = headPart.indexOf('/')
    if (slash > 0 && slash < headPart.length - 1 && !headPart.startsWith('refs/')) {
      return {
        remote: headPart.slice(0, slash),
        branch: stripRefsHeads(headPart.slice(slash + 1)),
        ...(baseBranch ? { baseBranch } : {})
      }
    }
    return {
      remote: 'origin',
      branch: stripRefsHeads(headPart),
      ...(baseBranch ? { baseBranch } : {})
    }
  }
  if (currentBranch) {
    return { remote: 'origin', branch: stripRefsHeads(currentBranch) }
  }
  return null
}

export function parseGitHubRepoSlug(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim()
  const httpsMatch = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
    trimmed
  )
  if (httpsMatch) {
    return `${httpsMatch[1]}/${httpsMatch[2]}`
  }
  const sshMatch = /^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
    trimmed
  )
  if (sshMatch) {
    return `${sshMatch[1]}/${sshMatch[2]}`
  }
  return null
}

export async function resolvePushRemoteUrl(
  remote: string,
  worktreePath: string,
  runCommand: CommandRunner
): Promise<string | null> {
  const pushUrlRes = await runCommand('git', ['remote', 'get-url', '--push', remote], {
    cwd: worktreePath,
    timeoutMs: COMMAND_TIMEOUT_MS
  })
  if (pushUrlRes.exitCode === 0 && pushUrlRes.stdout.trim()) {
    return pushUrlRes.stdout.trim()
  }
  const fetchUrlRes = await runCommand('git', ['remote', 'get-url', remote], {
    cwd: worktreePath,
    timeoutMs: COMMAND_TIMEOUT_MS
  })
  if (fetchUrlRes.exitCode === 0 && fetchUrlRes.stdout.trim()) {
    return fetchUrlRes.stdout.trim()
  }
  return null
}

type GhPrEntry = {
  number?: number
  url?: string
  state?: string
  isDraft?: boolean
  headRefName?: string
  headRefOid?: string
  baseRefName?: string
  headRepositoryOwner?: { login?: string }
}

function matchesPullRequest(
  pr: GhPrEntry,
  input: PullRequestProbeInput,
  expectedSha: string | undefined
): boolean {
  if (input.branch && pr.headRefName !== input.branch) {
    return false
  }
  if (input.headOwner) {
    const login = pr.headRepositoryOwner?.login
    if (!login || login.toLowerCase() !== input.headOwner.toLowerCase()) {
      return false
    }
  }
  if (input.baseBranch && pr.baseRefName !== input.baseBranch) {
    return false
  }
  if (expectedSha && pr.headRefOid?.toLowerCase() !== expectedSha) {
    return false
  }
  return true
}

function parseGhPrEntry(raw: unknown): GhPrEntry | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const url = 'url' in raw && typeof raw.url === 'string' ? raw.url : undefined
  if (!url) {
    return null
  }
  const number = 'number' in raw && typeof raw.number === 'number' ? raw.number : undefined
  const state = 'state' in raw && typeof raw.state === 'string' ? raw.state : undefined
  const isDraft = 'isDraft' in raw && raw.isDraft === true
  const headRefName =
    'headRefName' in raw && typeof raw.headRefName === 'string' ? raw.headRefName : undefined
  const headRefOid =
    'headRefOid' in raw && typeof raw.headRefOid === 'string' ? raw.headRefOid : undefined
  const baseRefName =
    'baseRefName' in raw && typeof raw.baseRefName === 'string' ? raw.baseRefName : undefined
  const headOwnerRaw =
    'headRepositoryOwner' in raw &&
    typeof raw.headRepositoryOwner === 'object' &&
    raw.headRepositoryOwner !== null &&
    'login' in raw.headRepositoryOwner &&
    typeof raw.headRepositoryOwner.login === 'string'
      ? raw.headRepositoryOwner.login
      : undefined
  return {
    number,
    url,
    state,
    isDraft,
    headRefName,
    headRefOid,
    baseRefName,
    ...(headOwnerRaw ? { headRepositoryOwner: { login: headOwnerRaw } } : {})
  }
}

async function defaultGitHubPullRequestProbe(
  input: PullRequestProbeInput,
  runCommand: CommandRunner
): Promise<ExternalEffectReconciliationResult> {
  const repoSlug = input.repoSlug ?? parseGitHubRepoSlug(input.remoteUrl)
  if (!repoSlug) {
    return {
      status: 'uncertain',
      note: 'Automatic PR reconciliation requires a resolvable GitHub owner/repo remote or an injected provider probe.'
    }
  }
  const refTrimmed = input.reference?.trim()
  const refPrMatch = refTrimmed ? PR_URL_PATTERN.exec(refTrimmed) : null
  const expectedSha =
    refTrimmed && FULL_SHA_PATTERN.test(refTrimmed) ? refTrimmed.toLowerCase() : undefined
  const prNumber = refPrMatch ? Number(refPrMatch[3]) : undefined
  const targetRepo = refPrMatch
    ? `${refPrMatch[1]}/${refPrMatch[2].replace(/\.git$/i, '')}`
    : repoSlug
  if (prNumber !== undefined) {
    const view = await runCommand(
      'gh',
      [
        'pr',
        'view',
        String(prNumber),
        '--repo',
        targetRepo,
        '--json',
        'number,url,state,isDraft,headRefName,headRefOid,baseRefName,headRepositoryOwner'
      ],
      { cwd: input.worktreePath, timeoutMs: COMMAND_TIMEOUT_MS }
    )
    if (view.exitCode !== 0) {
      return {
        status: 'uncertain',
        note: `PR #${prNumber} lookup failed in ${targetRepo}: ${view.stderr.trim() || 'gh failed'}`
      }
    }
    let parsedView: unknown
    try {
      parsedView = JSON.parse(view.stdout)
    } catch {
      return { status: 'uncertain', note: 'PR view returned invalid JSON.' }
    }
    const entry = parseGhPrEntry(parsedView)
    if (!entry || entry.state !== 'OPEN') {
      return {
        status: 'uncertain',
        note: entry
          ? `Referenced PR #${entry.number ?? prNumber} in ${targetRepo} is ${entry.state ?? 'unknown'}, not OPEN.`
          : 'PR view entry missing URL.'
      }
    }
    const stateLabel = entry.isDraft ? `${entry.state} (draft)` : entry.state
    return {
      status: 'confirmed',
      reference: entry.url,
      note: `Existing PR #${entry.number ?? prNumber} confirmed in ${targetRepo} (${stateLabel}).`
    }
  }

  const headArg = input.headOwner ? `${input.headOwner}:${input.branch}` : input.branch
  const ghArgs = [
    'pr',
    'list',
    '--repo',
    targetRepo,
    '--head',
    headArg,
    ...(input.baseBranch ? ['--base', input.baseBranch] : []),
    '--state',
    'all',
    '--json',
    'number,url,state,isDraft,headRefName,headRefOid,baseRefName,headRepositoryOwner',
    '--limit',
    '20'
  ]
  const prList = await runCommand('gh', ghArgs, {
    cwd: input.worktreePath,
    timeoutMs: COMMAND_TIMEOUT_MS
  })
  if (prList.exitCode !== 0) {
    return {
      status: 'uncertain',
      note: `PR query failed for ${targetRepo} head ${headArg}: ${prList.stderr.trim() || 'gh failed'}`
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
  const entries = parsed
    .map(parseGhPrEntry)
    .filter((entry): entry is GhPrEntry => entry !== null)
    .filter((entry) => matchesPullRequest(entry, input, expectedSha))
  const openMatches = entries.filter((entry) => entry.state === 'OPEN')
  if (openMatches.length === 1) {
    const pr = openMatches[0]
    const stateLabel = pr.isDraft ? `${pr.state} (draft)` : (pr.state ?? 'OPEN')
    return {
      status: 'confirmed',
      reference: pr.url,
      note: `Existing PR #${pr.number ?? '?'} confirmed in ${targetRepo} (${stateLabel}).`
    }
  }
  if (openMatches.length > 1) {
    return {
      status: 'uncertain',
      note: `Multiple OPEN pull requests (${openMatches.length}) matched ${targetRepo} head ${headArg}.`
    }
  }
  if (entries.length > 0) {
    return {
      status: 'uncertain',
      note: `Only historical (closed/merged) PR(s) matched ${targetRepo} head ${headArg}; refusing to confirm as newly created.`
    }
  }
  return {
    status: 'not_started',
    note: `No pull request found in ${targetRepo} for head ${headArg}${input.baseBranch ? ` base ${input.baseBranch}` : ''}.`
  }
}

export async function reconcilePullRequest(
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
  const ref = parseGitTarget(effect.target, currentBranch)
  if (!ref || (!ref.branch && ref.prNumber === undefined)) {
    return {
      status: 'uncertain',
      note: 'Cannot determine branch or PR target for pull request reconciliation.'
    }
  }
  const remoteUrl = (await resolvePushRemoteUrl(ref.remote, worktreePath, runCommand)) ?? ''
  const remoteRepo = parseGitHubRepoSlug(remoteUrl)
  const inferredHeadOwner = ref.headOwner ?? (remoteRepo ? remoteRepo.split('/')[0] : undefined)
  const probeInput: PullRequestProbeInput = {
    worktreePath,
    branch: ref.branch,
    remote: ref.remote,
    remoteUrl,
    ...(ref.repoSlug ? { repoSlug: ref.repoSlug } : remoteRepo ? { repoSlug: remoteRepo } : {}),
    ...(inferredHeadOwner ? { headOwner: inferredHeadOwner } : {}),
    ...(ref.baseBranch ? { baseBranch: ref.baseBranch } : {}),
    ...(effect.target ? { target: effect.target } : {}),
    ...(effect.reference
      ? { reference: effect.reference }
      : ref.prNumber !== undefined && ref.repoSlug
        ? { reference: `https://github.com/${ref.repoSlug}/pull/${ref.prNumber}` }
        : {})
  }
  if (probePullRequest) {
    return await probePullRequest(probeInput)
  }
  if (!probeInput.repoSlug) {
    return {
      status: 'uncertain',
      note: `Unable to resolve GitHub repository for remote ${ref.remote}.`
    }
  }
  return await defaultGitHubPullRequestProbe(probeInput, runCommand)
}
