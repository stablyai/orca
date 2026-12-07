import {
  buildPluginApprovalRequest,
  pluginNeedsCliApproval,
  pluginApprovalFingerprint,
  approvalCarryOverWhy,
  PLUGIN_APPROVAL_STALE_CODE,
  PLUGIN_INSTALL_FAILED_CODE,
  PluginApprovalRequiredError,
  PluginCliError,
  type PluginApprovalUpdateInfo
} from '../../../shared/plugins/approval/plugin-cli-approval'
import type { PluginConsentRequest } from '../../../shared/plugins/approval/plugin-consent-request'
import { pluginUpdateGrowsAccess } from '../../../shared/plugins/approval/plugin-update-access-growth'
import { parsePluginGitInstallInput } from '../../../shared/plugins/installation/plugin-git-install-input'
import {
  pluginInstallSourceLines,
  type PluginInstallSourceInfo
} from '../../../shared/plugins/installation/plugin-install-source-info'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { PluginPolicySource } from '../activation/plugin-activation-policy'
import {
  installCatalogReleaseWithApproval,
  readApprovedPredecessor,
  readPreviewAccessGrowth
} from '../catalog/plugin-update-approval'
import { catalogInstallCandidate, type PluginCliCatalogs } from './plugin-cli-catalog-candidates'
import { installedRecordOf, keptSourceInfo, pluginInstallMove } from './plugin-cli-install-identity'
import {
  gitInstallCandidate,
  installFailed,
  localInstallCandidate,
  type PluginCliCandidateHost,
  type PluginCliInstallCandidate
} from './plugin-cli-install-candidates'
import {
  approvePluginFromCli,
  type PluginCliApprovalOutcome,
  type PluginCliApprovalService
} from './plugin-cli-approval'
import { assertPluginSystemEnabled } from '../development/plugin-dev-folders'
import { assertTeamAllowsUncatalogedPlugin } from '../installation/plugin-team-install-policy'

export type PluginCliInstallService = PluginCliApprovalService & {
  readonly options: PluginCliApprovalService['options'] &
    PluginPolicySource & { userDataPath: string; hostVersion: string }
  refresh: () => Promise<void>
}

export type PluginCliInstallDeps = {
  service: PluginCliInstallService
  catalogs: PluginCliCatalogs
  applyConsent: (request: PluginConsentRequest) => Promise<void>
  executionHost: string
  caller: RpcCallerIdentity | undefined
}

export type PluginCliInstallSpec =
  | { kind: 'catalog'; pluginKey: string; catalog?: string }
  | { kind: 'git'; input: string }
  | { kind: 'local-path'; path: string }

/** `kept`: an update that asks for nothing new keeps the running version's approval. */
export type PluginCliInstallApproval = PluginCliApprovalOutcome | 'kept' | 'not-approved'

export type PluginCliInstallOutcome = {
  pluginKey: string
  version: string
  previousVersion: string | null
  contentHash: string
  resolvedCommit: string | null
  approval: PluginCliInstallApproval
  /** The source the install kept: an earlier record's when its identical bytes were already installed. */
  source: PluginInstallSourceInfo
  /** Set when identical bytes kept an earlier record whose displayed provenance differs. */
  requestedSource?: PluginInstallSourceInfo
}

export function candidateHost(deps: PluginCliInstallDeps): PluginCliCandidateHost {
  const { options } = deps.service
  return {
    userDataPath: options.userDataPath,
    hostVersion: options.hostVersion,
    executionHost: deps.executionHost,
    blockedPluginReason: (pluginKey) => {
      const block = options.getPluginKillListEntry?.(pluginKey)
      return block?.team ? null : (block?.reason ?? null)
    }
  }
}

const GIT_INPUT_ERRORS: Record<string, string> = {
  'missing-git-url': 'Pass a repository such as owner/repo or a Git URL.',
  'git-url-credentials':
    "Remove the username or token from the URL. Orca uses the Orca host's own Git sign-in (credential helper or SSH agent).",
  'invalid-git-url':
    'Use owner/repo, an https:// or ssh:// repository URL, git@host:owner/repo.git, or a release, tag, tree or file page URL.',
  'invalid-git-ref': "The version after @ or # isn't a valid tag, branch or commit name."
}

function parseGitSpec(input: string): { url: string; ref: string } {
  const parsed = parsePluginGitInstallInput(input)
  if (!parsed.ok) {
    throw new PluginCliError('invalid_argument', GIT_INPUT_ERRORS[parsed.reason] ?? parsed.reason, {
      input: parsed.reason === 'git-url-credentials' ? '(redacted)' : input,
      nextSteps: ['Fix the source and run the command again.']
    })
  }
  return { url: parsed.url, ref: parsed.ref }
}

async function candidateFor(
  deps: PluginCliInstallDeps,
  spec: PluginCliInstallSpec
): Promise<PluginCliInstallCandidate> {
  const host = candidateHost(deps)
  if (spec.kind !== 'catalog') {
    assertTeamAllowsUncatalogedPlugin()
  }
  switch (spec.kind) {
    case 'catalog':
      return catalogInstallCandidate(host, deps.catalogs, spec.pluginKey, spec.catalog)
    case 'local-path':
      return localInstallCandidate(host, spec.path)
    case 'git': {
      const candidate = await gitInstallCandidate(host, parseGitSpec(spec.input))
      if (!candidate) {
        throw installFailed('Nothing to install.')
      }
      return candidate
    }
  }
}

/**
 * A failure after the candidate's bytes landed still says so: the error names the installed version
 * instead of reading as "nothing was installed". Read from the lockfile, not from the thrown error.
 * An approval still owed after the write keeps its approval error, marked as installed from its source.
 */
async function afterInstallFailure(
  deps: PluginCliInstallDeps,
  candidate: PluginCliInstallCandidate,
  approvedVersion: string | null,
  error: unknown
): Promise<unknown> {
  const lockfile = await deps.catalogs.installer.readInstallLockfile().catch(() => null)
  const entry = installedRecordOf(lockfile, candidate)
  if (!entry) {
    return error
  }
  if (error instanceof PluginApprovalRequiredError) {
    if (
      error.data.isDev ||
      error.data.approvalFingerprint !==
        pluginApprovalFingerprint({
          pluginKey: candidate.pluginKey,
          manifest: candidate.manifest,
          consentFingerprint: candidate.consentFingerprint,
          contentIdentity: candidate.contentHash,
          isDev: false
        })
    ) {
      return new PluginApprovalRequiredError(
        {
          ...error.data,
          nextSteps: [
            `${entry.pluginKey} ${entry.version} is installed; this approval request is for a different discovered copy.`,
            ...error.data.nextSteps
          ]
        },
        error.code === PLUGIN_APPROVAL_STALE_CODE
      )
    }
    return new PluginApprovalRequiredError(
      {
        ...error.data,
        installed: { version: entry.version },
        source: candidate.source,
        // Why: the only approval still owed after the write is one the approved version could not carry over.
        ...(approvedVersion ? { why: approvalCarryOverWhy(approvedVersion) } : {})
      },
      error.code === PLUGIN_APPROVAL_STALE_CODE
    )
  }
  const reason = error instanceof Error ? error.message : String(error)
  return new PluginCliError(
    PLUGIN_INSTALL_FAILED_CODE,
    `${candidate.pluginKey} ${entry.version} is installed, but finishing the install failed: ${reason}`,
    {
      pluginKey: candidate.pluginKey,
      version: entry.version,
      installed: true,
      nextSteps: ['Run `orca plugin list` to see what is installed and enabled now.']
    }
  )
}

/**
 * Decides approval before anything is written, then installs. Code needs `--approve` bound to
 * these bytes; an update keeps its approval only from the same place with no new access.
 */
export async function settlePluginCliCandidate(
  deps: PluginCliInstallDeps,
  candidate: PluginCliInstallCandidate,
  action: 'install' | 'update',
  approvalFingerprint: string | undefined
): Promise<PluginCliInstallOutcome> {
  const { service, applyConsent } = deps
  const { pluginKey } = candidate
  const previous = (await deps.catalogs.installer.readInstallLockfile()).plugins[pluginKey] ?? null
  const predecessor = readApprovedPredecessor(service.options, service.findValidPlugin(pluginKey))
  const repositoryMoved = previous ? pluginInstallMove(previous.source, candidate.location) : null
  const growth = predecessor ? await readPreviewAccessGrowth(predecessor, candidate) : null
  const keepsApproval =
    growth !== null && repositoryMoved === null && !pluginUpdateGrowsAccess(growth)
  // Why: updating a plugin that is not running grants nothing; it stays as the user left it.
  const grants = action === 'install' || predecessor !== null
  // Why a move needs the flag for every kind: a content-only fingerprint does not name its source.
  const needsFlag =
    grants &&
    (repositoryMoved !== null || (!keepsApproval && pluginNeedsCliApproval(candidate.manifest)))
  if (needsFlag) {
    const update: PluginApprovalUpdateInfo | undefined = previous
      ? { fromVersion: previous.version, growth, repositoryMoved }
      : undefined
    const request = buildPluginApprovalRequest(
      {
        pluginKey,
        manifest: candidate.manifest,
        consentFingerprint: candidate.consentFingerprint,
        contentIdentity: candidate.contentHash,
        isDev: false
      },
      action,
      { source: candidate.source, ...(update ? { update } : {}) }
    )
    request.nextSteps.push(
      previous
        ? `Nothing changed: ${pluginKey} ${previous.version} stays as it is until this is approved.`
        : 'Nothing was installed.'
    )
    if (approvalFingerprint !== request.approvalFingerprint) {
      throw new PluginApprovalRequiredError(request, approvalFingerprint !== undefined)
    }
  }
  // Why: the bytes may land before a later step fails; the error must then say they are installed.
  const outcome = await installCatalogReleaseWithApproval({
    pluginKey,
    pluginService: service,
    install: candidate.install,
    approve: (key, reviewedFingerprint) =>
      applyConsent({ pluginKey: key, reviewedFingerprint, decision: 'approve' })
  }).catch(async (error: unknown) => {
    throw await afterInstallFailure(deps, candidate, predecessor?.manifest.version ?? null, error)
  })
  if (!outcome.ok) {
    throw installFailed(`Could not install ${pluginKey}: ${outcome.error}`, { pluginKey })
  }
  const approval: PluginCliInstallApproval =
    outcome.needsReview === false
      ? 'kept'
      : !grants
        ? 'not-approved'
        : await approvePluginFromCli({
            service,
            applyConsent,
            pluginKey,
            approvalFingerprint: needsFlag ? approvalFingerprint : undefined,
            action,
            caller: deps.caller
          }).catch(async (error: unknown) => {
            throw await afterInstallFailure(
              deps,
              candidate,
              predecessor?.manifest.version ?? null,
              error
            )
          })
  // Why the publication's own record: same bytes keep the earlier install's provenance, so report that.
  const { kept } = outcome
  const source = kept ? keptSourceInfo(kept, candidate.source) : candidate.source
  return {
    pluginKey,
    version: outcome.version,
    previousVersion: previous?.version ?? null,
    contentHash: outcome.contentHash,
    resolvedCommit: kept ? kept.resolvedCommit : outcome.resolvedCommit,
    approval,
    source,
    ...(kept &&
    pluginInstallSourceLines(source).join('\n') !==
      pluginInstallSourceLines(candidate.source).join('\n')
      ? { requestedSource: candidate.source }
      : {})
  }
}

export async function installPluginFromCli(
  deps: PluginCliInstallDeps,
  spec: PluginCliInstallSpec,
  approvalFingerprint: string | undefined
): Promise<PluginCliInstallOutcome> {
  assertPluginSystemEnabled(deps.service)
  const candidate = await candidateFor(deps, spec)
  try {
    return await settlePluginCliCandidate(deps, candidate, 'install', approvalFingerprint)
  } finally {
    await candidate.dispose()
  }
}
