import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { normalizeRepoSourceControlAiOverrides } from '../../../shared/source-control/ai/settings/source-control-ai-repo-settings'
import { splitWorktreeId } from '../../../shared/worktree/id'
import {
  PREFLIGHT_CONFIRM_FAILED_MSG,
  RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS,
  requirePreflightBudget,
  sendRelayProbe,
  waitForWithSignal,
  type RelayAntigravityProbeArgs
} from './relay-antigravity-host-probes'

export type HostRepoOverride = {
  sourceControlAi?: ReturnType<typeof normalizeRepoSourceControlAiOverrides>
} | null

export type RepoShowOutcome =
  | { kind: 'stale' }
  | { kind: 'override'; repo: HostRepoOverride }
  | { kind: 'ambiguous' }

type WorktreeShowOutcome = { kind: 'stale' } | { kind: 'found'; repoId: string; hostId?: string }

const worktreeShowReplySchema = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      worktree: z.looseObject({ repoId: z.string(), hostId: z.string().optional() })
    })
  })
)

const repoShowReplySchema = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      repo: z.looseObject({ id: z.string(), sourceControlAi: z.unknown().optional() })
    })
  })
)

const repoListReplySchema = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      repos: z.array(z.looseObject({ id: z.string(), sourceControlAi: z.unknown().optional() }))
    })
  })
)

const errorReplySchema = lazyZodSchema(() =>
  z.looseObject({ ok: z.literal(false), error: z.looseObject({ code: z.string() }) })
)

const replyMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    _meta: z.looseObject({ runtimeId: z.string().nullable().optional() }).optional()
  })
)

function toRepoOverride(sourceControlAi: unknown): HostRepoOverride {
  return sourceControlAi === undefined
    ? null
    : { sourceControlAi: normalizeRepoSourceControlAiOverrides(sourceControlAi) }
}

async function probeRepoListFallback(
  args: RelayAntigravityProbeArgs,
  repoId: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RepoShowOutcome> {
  const reply = await sendRelayProbe(
    args,
    'relay-antigravity-repos',
    'repo.list',
    {},
    timeoutMs,
    signal
  )
  if (!args.isCurrent()) {
    return { kind: 'stale' }
  }
  const parsed = repoListReplySchema.safeParse(reply)
  if (!parsed.success) {
    throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
  }
  const matched = parsed.data.result.repos.find((repo) => repo.id === repoId)
  return { kind: 'override', repo: toRepoOverride(matched?.sourceControlAi) }
}

async function probeRepoShow(
  args: RelayAntigravityProbeArgs,
  repoId: string,
  hostId: string | undefined,
  hostRuntimeId: string | null,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RepoShowOutcome> {
  if (!args.hosts || !args.host) {
    return probeRepoListFallback(args, repoId, timeoutMs, signal)
  }
  const deadline = Date.now() + timeoutMs
  const params = hostId ? { repo: `id:${repoId}`, repoHostId: hostId } : { repo: `id:${repoId}` }
  // Fence on pairingRevision only so a host restart whose new runtimeId lags in the desktop store
  // is not rejected before dialing; verify reply._meta.runtimeId against hostRuntimeId below.
  const expected =
    args.host.pairingRevision !== undefined
      ? { pairingRevision: args.host.pairingRevision, runtimeId: null }
      : undefined
  // Mobile scope forbids repo.show on shipped legacy hosts; desktop runtime-paired scope allows it since PR #980
  // and returns a single repo (~1 KB) instead of full repo.list (>4 MiB on large catalogs).
  const reply = await waitForWithSignal(
    args.hosts.call(args.host, 'repo.show', params, {
      timeoutMs,
      signal,
      ...(args.audience ? { audience: args.audience } : {}),
      ...(expected ? { expected } : {})
    }),
    signal,
    timeoutMs
  )
  if (!args.isCurrent()) {
    return { kind: 'stale' }
  }
  const replyRuntimeId = replyMetaSchema.safeParse(reply).data?._meta?.runtimeId || null
  const runtimeMatches = hostRuntimeId === null || replyRuntimeId === hostRuntimeId
  const parsed = repoShowReplySchema.safeParse(reply)
  if (parsed.success) {
    if (!runtimeMatches) {
      throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
    }
    return { kind: 'override', repo: toRepoOverride(parsed.data.result.repo.sourceControlAi) }
  }
  const errorCode = errorReplySchema.safeParse(reply).data?.error.code
  if (errorCode === 'repo_not_found') {
    if (!runtimeMatches) {
      throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
    }
    return { kind: 'override', repo: null }
  }
  if (errorCode === 'selector_ambiguous' && !hostId) {
    if (!runtimeMatches) {
      throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
    }
    return { kind: 'ambiguous' }
  }
  if (
    (errorCode === 'forbidden' || errorCode === 'method_not_found') &&
    (hostRuntimeId === null || replyRuntimeId === null || replyRuntimeId === hostRuntimeId)
  ) {
    return probeRepoListFallback(args, repoId, Math.max(0, deadline - Date.now()), signal)
  }
  throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
}

async function fetchRepoShow(
  args: RelayAntigravityProbeArgs,
  repoId: string,
  hostId: string | undefined,
  hostRuntimeId: string | null,
  remainingMs: () => number
): Promise<RepoShowOutcome> {
  const callerTimeoutMs = requirePreflightBudget(args.signal, remainingMs)
  const cache = args.capabilityCache
  if (!cache) {
    return probeRepoShow(args, repoId, hostId, hostRuntimeId, callerTimeoutMs, args.signal)
  }
  const key = `${repoId}\0${hostId ?? ''}`
  const inFlightMap = (cache.repoShowInFlight ??= new Map())
  let probe = inFlightMap.get(key)
  if (!probe) {
    const timeoutMs = Math.min(args.timeoutMs, RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS)
    const created = probeRepoShow(
      args,
      repoId,
      hostId,
      hostRuntimeId,
      timeoutMs,
      args.connectionSignal
    ).finally(() => {
      if (inFlightMap.get(key) === created) {
        inFlightMap.delete(key)
      }
    })
    // Prevent unhandled rejection if the only caller aborts before the shared repo probe settles.
    void created.catch(() => undefined)
    inFlightMap.set(key, created)
    probe = created
  }
  return waitForWithSignal(probe, args.signal, remainingMs())
}

async function probeWorktreeRepo(
  args: RelayAntigravityProbeArgs,
  worktree: string,
  remainingMs: () => number
): Promise<WorktreeShowOutcome> {
  const timeoutMs = requirePreflightBudget(args.signal, remainingMs)
  const reply = await sendRelayProbe(
    args,
    'relay-antigravity-worktree',
    'worktree.show',
    { worktree },
    timeoutMs,
    args.signal
  )
  if (!args.isCurrent()) {
    return { kind: 'stale' }
  }
  const parsed = worktreeShowReplySchema.safeParse(reply)
  if (!parsed.success) {
    throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
  }
  const { repoId, hostId } = parsed.data.result.worktree
  return { kind: 'found', repoId, hostId }
}

function unwrapOverride(outcome: RepoShowOutcome): HostRepoOverride {
  if (outcome.kind === 'stale') {
    return null
  }
  if (outcome.kind === 'override') {
    return outcome.repo
  }
  throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
}

export async function readHostRepoOverride(
  args: RelayAntigravityProbeArgs,
  worktree: string,
  hostRuntimeId: string | null,
  remainingMs: () => number
): Promise<HostRepoOverride> {
  const knownRepoId = worktree.startsWith('id:')
    ? (splitWorktreeId(worktree.slice(3))?.repoId ?? null)
    : null
  if (knownRepoId) {
    const outcome = await fetchRepoShow(args, knownRepoId, undefined, hostRuntimeId, remainingMs)
    if (outcome.kind !== 'ambiguous') {
      return unwrapOverride(outcome)
    }
  }
  const resolved = await probeWorktreeRepo(args, worktree, remainingMs)
  if (resolved.kind !== 'found') {
    return null
  }
  if (knownRepoId && !resolved.hostId) {
    throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
  }
  return unwrapOverride(
    await fetchRepoShow(args, resolved.repoId, resolved.hostId, hostRuntimeId, remainingMs)
  )
}
