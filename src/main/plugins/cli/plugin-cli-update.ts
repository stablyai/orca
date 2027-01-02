import { join } from 'node:path'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type {
  PluginCliUpdateAllResult,
  PluginCliUpdateOutcome
} from '#shared/plugins/installation/plugin-cli-replies'
import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import {
  PLUGIN_APPROVAL_REQUIRED_CODE,
  PLUGIN_INSTALL_FAILED_CODE,
  PLUGIN_NOT_FOUND_CODE,
  PluginApprovalRequiredError,
  PluginCliError
} from '#shared/plugins/approval/plugin-cli-approval'
import {
  PLUGIN_COMMIT_PATTERN,
  type PluginLockEntry
} from '#shared/plugins/installation/plugin-install-lockfile'
import { errorMessage } from '#shared/errors/error-message'
import { verifyHashAddressedPluginContent } from '../artifacts/plugin-content-integrity'
import { getUserPluginsDir, type ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { catalogUpdateCandidate } from './plugin-cli-catalog-candidates'
import {
  gitInstallCandidate,
  localInstallCandidate,
  type PluginCliInstallCandidate,
  type PluginCliSettledCandidate
} from './plugin-cli-install-candidates'
import {
  candidateHost,
  settlePluginCliCandidate,
  type PluginCliInstallDeps
} from './plugin-cli-install'
import { approvePluginFromCli } from './plugin-cli-approval'
import { assertPluginSystemEnabled } from '../development/plugin-dev-folders'

type SettledUpdate = Exclude<PluginCliUpdateOutcome, { status: 'updated' }>

async function updateCandidate(
  deps: PluginCliInstallDeps,
  entry: PluginLockEntry,
  settleDroppedCatalog: boolean,
  isIntact: () => Promise<boolean>
): Promise<PluginCliInstallCandidate | PluginCliSettledCandidate> {
  const host = candidateHost(deps)
  const { source } = entry
  switch (source.kind) {
    case 'bundled':
      return { status: 'pinned', reason: 'It is bundled with Orca and updates with Orca.' }
    case 'marketplace':
      return catalogUpdateCandidate(host, deps.catalogs, entry, settleDroppedCatalog)
    case 'local-path':
      return localInstallCandidate(host, source.path)
    case 'git': {
      if (PLUGIN_COMMIT_PATTERN.test(source.ref)) {
        return {
          status: 'pinned',
          reason: `It is pinned to commit ${source.ref.slice(0, 12)}. Install a tag or branch to follow new versions.`
        }
      }
      // Why: an install from a version tag follows the newest version tag, like a fresh install.
      const followsTags = isValidAppVersion(source.ref)
      const intact = await isIntact()
      const stopped: { settled: PluginCliSettledCandidate | null } = { settled: null }
      const candidate = await gitInstallCandidate(
        host,
        { url: source.url, ref: followsTags ? '' : source.ref },
        (resolved) => {
          if (resolved.commit === entry.resolvedCommit) {
            if (!intact) {
              return 'continue'
            }
            stopped.settled = { status: 'up-to-date', reason: `${resolved.ref} is installed.` }
          } else if (followsTags && compareAppVersions(resolved.ref, source.ref) <= 0) {
            stopped.settled = {
              status: 'up-to-date',
              reason: `No version newer than ${source.ref}.`
            }
          }
          return stopped.settled ? 'stop' : 'continue'
        }
      )
      return candidate ?? stopped.settled ?? { status: 'up-to-date', reason: 'Nothing newer.' }
    }
  }
}

/** Read back: another copy may have loaded since, and the safety list keeps an approved plugin off. */
function isEnabled(deps: PluginCliInstallDeps, copy: ValidDiscoveredPlugin): boolean {
  const now = deps.service.findApprovedPlugin(copy.pluginKey)
  return (
    now?.rootDir === copy.rootDir &&
    now.consentFingerprint === copy.consentFingerprint &&
    now.manifest.version === copy.manifest.version
  )
}

function isCandidate(
  value: PluginCliInstallCandidate | PluginCliSettledCandidate
): value is PluginCliInstallCandidate {
  return 'install' in value
}

export async function updatePluginFromCli(
  deps: PluginCliInstallDeps,
  pluginKey: string,
  approvalFingerprint: string | undefined,
  options: { settleDroppedCatalog?: boolean } = {}
): Promise<PluginCliUpdateOutcome> {
  assertPluginSystemEnabled(deps.service)
  const entry = (await deps.catalogs.installer.readInstallLockfile()).plugins[pluginKey]
  if (!entry) {
    throw new PluginCliError(
      PLUGIN_NOT_FOUND_CODE,
      `${pluginKey} is not installed on this Orca host.`,
      {
        pluginKey,
        nextSteps: [
          '`orca plugin list` shows installed plugins; development folders update when their files change.'
        ]
      }
    )
  }
  // An update that brings the same bytes still replaces an installed folder damaged on disk.
  // Lazy because pinned installs never need the full-tree read.
  let integrity: ReturnType<typeof verifyHashAddressedPluginContent> | undefined
  const isIntact = async (): Promise<boolean> => {
    integrity ??= verifyHashAddressedPluginContent({
      rootDir: join(
        getUserPluginsDir(deps.service.options.userDataPath),
        pluginKey,
        entry.contentHash
      ),
      contentHash: entry.contentHash
    })
    return (await integrity).ok
  }
  const next = await updateCandidate(deps, entry, options.settleDroppedCatalog === true, isIntact)
  if (isCandidate(next)) {
    try {
      if (next.pluginKey !== pluginKey) {
        throw new PluginCliError(
          PLUGIN_INSTALL_FAILED_CODE,
          `Cannot update ${pluginKey}: its source now contains ${next.pluginKey}.`,
          {
            pluginKey,
            nextSteps: [
              `Install ${next.pluginKey} with \`orca plugin install\`, or restore the source's plugin id to keep updating ${pluginKey}.`
            ]
          }
        )
      }
      if (next.contentHash !== entry.contentHash || !(await isIntact())) {
        return {
          status: 'updated',
          ...(await settlePluginCliCandidate(deps, next, 'update', approvalFingerprint))
        }
      }
    } finally {
      await next.dispose()
    }
  }
  const settled = isCandidate(next)
    ? { status: 'up-to-date' as const, reason: 'Nothing newer.' }
    : next
  const copy = deps.service.findValidPlugin(pluginKey)
  // Why: an update that installed but could not keep its approval asks to re-run with --approve.
  const approval =
    approvalFingerprint === undefined
      ? undefined
      : await approvePluginFromCli({
          service: deps.service,
          applyConsent: deps.applyConsent,
          pluginKey,
          approvalFingerprint,
          action: 'update',
          caller: deps.caller
        })
  return {
    ...settled,
    pluginKey,
    version: entry.version,
    ...(approval ? ({ approval } satisfies AddedReplyField<SettledUpdate, 'approval'>) : {}),
    ...(approval && copy
      ? ({
          approvedCopy: {
            version: copy.manifest.version,
            isDev: copy.isDev,
            enabled: isEnabled(deps, copy)
          }
        } satisfies AddedReplyField<SettledUpdate, 'approvedCopy'>)
      : {})
  }
}

/** Updates every install it can; approvals and failures are collected, never fatal to the rest. */
export async function updateAllPluginsFromCli(
  deps: PluginCliInstallDeps
): Promise<PluginCliUpdateAllResult> {
  assertPluginSystemEnabled(deps.service)
  const lock = await deps.catalogs.installer.readInstallLockfile()
  const result: PluginCliUpdateAllResult = { updates: [], approvals: [], failed: [] }
  for (const entry of Object.values(lock.plugins)) {
    if (entry.source.kind === 'bundled') {
      continue
    }
    try {
      result.updates.push(
        await updatePluginFromCli(deps, entry.pluginKey, undefined, { settleDroppedCatalog: true })
      )
    } catch (error) {
      if (error instanceof PluginApprovalRequiredError) {
        result.approvals.push(error.data)
      } else {
        result.failed.push({
          pluginKey: entry.pluginKey,
          code:
            error instanceof PluginCliError || error instanceof PluginApprovalRequiredError
              ? error.code
              : 'plugin_install_failed',
          message: errorMessage(error)
        })
      }
    }
  }
  return result
}

/** `--all` exits like a single update: approval_required when any plugin waits on approval. */
export function updateAllApprovalError(result: PluginCliUpdateAllResult): PluginCliError | null {
  if (result.approvals.length === 0) {
    return null
  }
  const updated = result.updates.filter((outcome) => outcome.status === 'updated')
  const lines = [
    `${result.approvals.length} plugin update(s) need approval before they install:`,
    ...result.approvals.map(
      (request) =>
        `- ${request.pluginKey} ${request.version}: ${request.grants.executionDescription} Fingerprint: ${request.approvalFingerprint}`
    ),
    ...(updated.length > 0
      ? [
          `Updated: ${updated.map((outcome) => `${outcome.pluginKey} ${outcome.version}`).join(', ')}.`
        ]
      : [])
  ]
  return new PluginCliError(PLUGIN_APPROVAL_REQUIRED_CODE, lines.join('\n'), {
    ...result,
    nextSteps: [
      result.approvals.some((request) => request.update?.growth?.chatApp)
        ? 'Each update below grows access, comes from a different repository or replaces a plugin that connects a chat app. Confirm with your user first.'
        : 'Each update below grows access or comes from a different repository. Confirm with your user first.',
      ...result.approvals.map(
        (request) =>
          `To approve ${request.pluginKey}, run: orca plugin update ${request.pluginKey} ${request.approveFlag}`
      )
    ]
  })
}
