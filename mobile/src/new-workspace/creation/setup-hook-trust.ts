import { hostRepoId } from '../../tasks/repositories/twin-repo-ids'
import type { PersistedTrustedOrcaHooks } from '../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import {
  canUseRepoWideTrust,
  isOrcaHookContentApproved,
  isOrcaHookRepoIdOnSeveralHosts,
  repoRequiresVersionedSetupTrust,
  type OrcaHookTrustKind,
  type OrcaHookTrustRepoRef,
  withOrcaHookRepoAlwaysTrusted,
  withOrcaHookScriptConfirmed
} from '../../../../src/shared/workspace-setup/hooks/orca-hook-trust-entries'
import { EMPTY_ORCA_HOOK_CONTENT_HASH } from '../../../../src/shared/hashing/orca-hook-content-hash'
import type { SetupHooksCreateSource } from '../../../../src/shared/worktree/setup-hooks-create-source'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import { translate } from '../../i18n/mobile-i18n'
import type { OrcaHookTrustPrompt } from '../../components/hook-trust/OrcaHookTrustDrawer'
import {
  orcaHookTrustMutationWrite,
  taskUiStateRead,
  taskUiStateWrite
} from '../../tasks/screen-state/mobile-task-runtime-operations'
import { newWorkspaceUiTrustSchema } from './runtime/new-workspace-reply-schema'
import { repoSetupHooksRead } from './mobile-workspace-source-operations'

function approvalsLoadFailed(): string {
  return translate(
    'tasks.workspaceTrustDrawers.loadApprovalsFailed',
    'Could not load current orca.yaml approvals.'
  )
}

export type SetupHookTrust = {
  contentHash: string
  scriptContent: string
}

/** Same-id repos on several hosts or per-version setup repos keep per-version approvals; an unknown repo list can't rule that out. */
export function usesVersionedOrcaHookTrust(
  repos: readonly OrcaHookTrustRepoRef[] | null,
  repoId: string,
  kind?: OrcaHookTrustKind
): boolean {
  if (!repos) {
    return true
  }
  const listed = asHostRepos(repos)
  const id = hostRepoId(repoId)
  return (
    isOrcaHookRepoIdOnSeveralHosts(listed, id) ||
    (kind === 'setup' && repoRequiresVersionedSetupTrust(listed, id, kind))
  )
}

/** Trust is the host's: an aliased twin still counts as one id on several hosts. */
function asHostRepos<T extends { id: string }>(repos: readonly T[]): T[] {
  return repos.map((repo) => ({ ...repo, id: hostRepoId(repo.id) }))
}

export function isOrcaHookTrusted(
  trust: PersistedTrustedOrcaHooks,
  repos: readonly OrcaHookTrustRepoRef[] | null,
  repoId: string,
  kind: OrcaHookTrustKind,
  contentHash: string,
  _options: { sharedFolderArchive?: boolean } = {}
): boolean {
  const id = hostRepoId(repoId)
  return (
    (repos !== null && canUseRepoWideTrust(trust, asHostRepos(repos), id, { scriptKind: kind })) ||
    isOrcaHookContentApproved(trust, id, kind, contentHash)
  )
}

export function wasOrcaHookPreviouslyApproved(
  trust: PersistedTrustedOrcaHooks,
  repoId: string,
  kind: OrcaHookTrustKind
): boolean {
  return Boolean(trust[hostRepoId(repoId)]?.[kind]?.contentHash)
}

/** Setup may run unless skipped: explicitly, or by inheriting the project's run-by-default policy. */
export function createMayRunSetup(
  decision: 'inherit' | 'run' | 'skip',
  runPolicy: 'ask' | 'run-by-default' | 'skip-by-default' | undefined
): boolean {
  return decision === 'run' || (decision === 'inherit' && runPolicy !== 'skip-by-default')
}

/** Whether a create's setup needs a trust check. One landing in another repo is checked unless skipped, as the selected repo's policy says nothing about it. */
export function createSetupNeedsTrustCheck(args: {
  sameRepo: boolean
  decision: 'inherit' | 'run' | 'skip'
  runPolicy: 'ask' | 'run-by-default' | 'skip-by-default' | undefined
}): boolean {
  return args.sameRepo ? createMayRunSetup(args.decision, args.runPolicy) : args.decision !== 'skip'
}

/** What a create sends once its setup is approved: a hash pins the run to the shown content. */
export type CreateSetupApproval = { approvedSetupHash?: string }

/** Approves a create's setup without asking, or returns a prompt with the setup of the ref it checks out. */
export async function resolveCreateSetupApproval(args: {
  client: RpcClient
  trust: PersistedTrustedOrcaHooks
  repos: readonly OrcaHookTrustRepoRef[]
  repo: { id: string; displayName: string }
  createSource: SetupHooksCreateSource
}): Promise<{ approved: CreateSetupApproval } | { ask: OrcaHookTrustPrompt }> {
  const repoId = args.repo.id
  const trustId = hostRepoId(repoId)
  if (canUseRepoWideTrust(args.trust, asHostRepos(args.repos), trustId, { scriptKind: 'setup' })) {
    return { approved: {} }
  }
  // Older hosts ignore createSource and report the project checkout's setup.
  const reply = repoSetupHooksRead.interpret(
    await repoSetupHooksRead.request(args.client, {
      repo: `id:${repoId}`,
      createSource: args.createSource
    })
  )
  const setupTrust = normalizeSetupHookTrust(reply.setupTrust)
  if (!setupTrust) {
    // As desktop: approving no shared setup pins empty content, so setup the created branch adds is re-asked.
    // Hosts that didn't read hooks here (SSH, another host's folder) omit setupConfig and can't recover it.
    return {
      approved:
        reply.setupConfig === undefined ? {} : { approvedSetupHash: EMPTY_ORCA_HOOK_CONTENT_HASH }
    }
  }
  if (isOrcaHookContentApproved(args.trust, trustId, 'setup', setupTrust.contentHash)) {
    // A saved grant can be revoked before creation. Only a fresh interactive choice
    // should authorize this create independently of the owner's current policy.
    if (repoRequiresVersionedSetupTrust(asHostRepos(args.repos), trustId, 'setup')) {
      return { approved: {} }
    }
    return { approved: { approvedSetupHash: setupTrust.contentHash } }
  }
  return {
    ask: {
      kind: 'setup',
      repoId,
      repoName: args.repo.displayName,
      scriptContent: setupTrust.scriptContent,
      contentHash: setupTrust.contentHash,
      previouslyApproved: wasOrcaHookPreviouslyApproved(args.trust, repoId, 'setup'),
      versionOnly: usesVersionedOrcaHookTrust(args.repos, repoId, 'setup')
    }
  }
}

/** Repo trust runs any content; otherwise the host runs only the shown content. */
export function approvedCreateSetup(
  repos: readonly OrcaHookTrustRepoRef[] | null,
  prompt: Pick<OrcaHookTrustPrompt, 'repoId' | 'contentHash'>,
  alwaysTrust: boolean
): CreateSetupApproval {
  return alwaysTrust && !usesVersionedOrcaHookTrust(repos, prompt.repoId, 'setup')
    ? {}
    : { approvedSetupHash: prompt.contentHash }
}

type HookTrustApproval = {
  client: RpcClient
  trust: PersistedTrustedOrcaHooks
  repos: readonly OrcaHookTrustRepoRef[] | null
  repoId: string
  contentHash: string
  alwaysTrust: boolean
  /** Explicit per-version persistence choice; false keeps Run once non-persisting. */
  saveVersion?: boolean
}

function isMissingAtomicHookTrustMethod(
  error: { code?: string; message?: string } | undefined
): boolean {
  return (
    error?.code === 'method_not_found' ||
    (error?.code === 'forbidden' &&
      Boolean(error.message?.toLowerCase().includes('not available to mobile clients')))
  )
}

/** A guarded save that got no reply, unlike a host's refusal. */
export class HookTrustUnansweredError extends Error {}

async function answered(request: () => Promise<RpcResponse>): Promise<RpcResponse> {
  try {
    return await request()
  } catch {
    throw new HookTrustUnansweredError()
  }
}

/** Run once stores nothing, Trust this version stores the hash, and Always trust stores repo trust. */
export async function persistOrcaHookTrustApproval(
  args: HookTrustApproval & {
    kind: OrcaHookTrustKind
    /** Sent with every request; one that then gets no reply throws HookTrustUnansweredError. */
    guard?: Pick<SendRequestOptions, 'failWhenDisconnected' | 'beforeSend'>
  }
): Promise<PersistedTrustedOrcaHooks> {
  const options: [SendRequestOptions?] = args.guard ? [args.guard] : []
  const send = args.guard ? answered : (request: () => Promise<RpcResponse>) => request()
  const repoId = hostRepoId(args.repoId)
  const versionOnly = usesVersionedOrcaHookTrust(args.repos, repoId, args.kind)
  const shouldSaveVersion =
    args.saveVersion !== undefined ? args.saveVersion && versionOnly : versionOnly
  const shouldAlwaysTrust = args.alwaysTrust && !versionOnly
  const confirmed = shouldSaveVersion
    ? withOrcaHookScriptConfirmed(args.trust, repoId, args.kind, args.contentHash)
    : args.trust
  const next = shouldAlwaysTrust ? withOrcaHookRepoAlwaysTrusted(confirmed, repoId) : confirmed
  if (next === args.trust) {
    return next
  }
  const mutations = [
    ...(shouldSaveVersion
      ? [
          {
            action: 'confirm' as const,
            repoId,
            kind: args.kind,
            contentHash: args.contentHash
          }
        ]
      : []),
    ...(shouldAlwaysTrust ? [{ action: 'alwaysTrust' as const, repoId }] : [])
  ]
  let persisted: PersistedTrustedOrcaHooks | null = null
  for (const mutation of mutations) {
    const response = await send(() =>
      orcaHookTrustMutationWrite.request(args.client, mutation, ...options)
    )
    if (!response.ok && isMissingAtomicHookTrustMethod(response.error)) {
      persisted = null
      break
    }
    const result = orcaHookTrustMutationWrite.interpret(response)
    persisted = newWorkspaceUiTrustSchema.parse(result)?.trustedOrcaHooks ?? next
  }
  if (persisted !== null) {
    return persisted
  }
  // Re-read authoritative trust before legacy ui.set fallback so concurrent revocations are not restored.
  const readResponse = await send(() => taskUiStateRead.request(args.client, undefined, ...options))
  if (!readResponse.ok) {
    throw new Error(readResponse.error?.message || approvalsLoadFailed())
  }
  const rawResult = readResponse.result
  if (
    !rawResult ||
    typeof rawResult !== 'object' ||
    !('ui' in rawResult) ||
    !rawResult.ui ||
    typeof rawResult.ui !== 'object' ||
    Array.isArray(rawResult.ui)
  ) {
    throw new Error(approvalsLoadFailed())
  }
  const rawUi = rawResult.ui
  if (
    'trustedOrcaHooks' in rawUi &&
    rawUi.trustedOrcaHooks !== undefined &&
    (rawUi.trustedOrcaHooks === null ||
      typeof rawUi.trustedOrcaHooks !== 'object' ||
      Array.isArray(rawUi.trustedOrcaHooks))
  ) {
    throw new Error(approvalsLoadFailed())
  }
  const parsedUi = newWorkspaceUiTrustSchema.parse(rawResult)
  if (!parsedUi) {
    throw new Error(approvalsLoadFailed())
  }
  const latestTrust = parsedUi.trustedOrcaHooks ?? {}
  const latestConfirmed = shouldSaveVersion
    ? withOrcaHookScriptConfirmed(latestTrust, repoId, args.kind, args.contentHash)
    : latestTrust
  const latestNext = shouldAlwaysTrust
    ? withOrcaHookRepoAlwaysTrusted(latestConfirmed, repoId)
    : latestConfirmed
  if (latestNext !== latestTrust) {
    taskUiStateWrite.interpret(
      await send(() =>
        taskUiStateWrite.request(args.client, { trustedOrcaHooks: latestNext }, ...options)
      )
    )
  }
  return latestNext
}

export function persistSetupHookTrustApproval(
  args: HookTrustApproval
): Promise<PersistedTrustedOrcaHooks> {
  return persistOrcaHookTrustApproval({ ...args, kind: 'setup' })
}

// Hooks may omit setupTrust; validate the pair here while preserving other host fields.
export function normalizeSetupHookTrust(
  setupTrust: { contentHash?: string; scriptContent?: string } | null | undefined
): SetupHookTrust | null {
  const contentHash = setupTrust?.contentHash
  const scriptContent = setupTrust?.scriptContent
  if (!contentHash || !scriptContent) {
    return null
  }
  return { ...setupTrust, contentHash, scriptContent }
}

// New hosts send setupConfig (orca.yaml setup plus defaultTabs commands); older ones only the effective setup script.
export function readRepoHooksSetupCommand(reply: {
  hooks?: { scripts?: { setup?: string } } | null
  setupConfig?: { command: string } | null
}): string | null {
  if (reply.setupConfig !== undefined) {
    return reply.setupConfig?.command.trim() || null
  }
  return reply.hooks?.scripts?.setup?.trim() || null
}
