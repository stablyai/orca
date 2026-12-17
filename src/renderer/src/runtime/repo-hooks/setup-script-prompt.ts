import { SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX } from '../../../../shared/workspace-setup/setup-script-prompt-dismissals'
import { getDefaultRepoHookSettings } from '../../../../shared/workspace-setup/repo-hook-settings-defaults'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { SetupScriptImportCandidate } from '../../../../shared/workspace-setup/setup-script-imports'
import type { RepoHookSettings } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { getRepoHostIdentityForParts } from '../../../../shared/repository/repo-host-identity'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { HookCheckResult } from '@/runtime/repo-hooks/runtime-hooks-client'
import { isRuntimeScopeForbiddenError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { hasEffectiveSetupCommand } from './setup-script-status'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

const RECIPE_DISMISSAL_PREFIX = `${SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX}recipe\0`

export type SetupScriptPromptInspection =
  | {
      status: 'ok'
      repoId: string
      hasEffectiveSetup: boolean
      hasSharedHooks: boolean
      candidate: SetupScriptImportCandidate | null
    }
  | {
      status: 'error'
      repoId: string
    }
  // Mobile-scope forbiddance is permanent; the global banner explains it, and retry-on-focus would repeatedly call hooksCheck.
  | {
      status: 'forbidden'
      repoId: string
    }
  // The repo's WSL distro is stopped: nothing to say until it runs, and a Retry could not succeed.
  | {
      status: 'distro-stopped'
      repoId: string
    }

/**
 * States the card shows nothing for: mobile-scope forbiddance (the global banner explains it) and a
 * stopped WSL distro (focus re-inspects, so the card returns once it runs; a Retry could not succeed).
 */
export function isSilentSetupScriptPromptState(state: { status: string }): boolean {
  return state.status === 'forbidden' || state.status === 'distro-stopped'
}

export async function inspectSetupScriptPromptState({
  repo,
  checkHooks,
  inspectImports,
  signal
}: {
  repo: Repo
  checkHooks: () => Promise<HookCheckResult>
  inspectImports: () => Promise<SetupScriptImportCandidate[]>
  signal?: AbortSignal
}): Promise<SetupScriptPromptInspection | null> {
  if (signal?.aborted) {
    return null
  }
  try {
    const hooksResult = await checkHooks()
    if (signal?.aborted) {
      return null
    }
    if (hooksResult.status === 'error') {
      return hooksResult.unavailable === 'wsl-distro-stopped'
        ? { status: 'distro-stopped', repoId: repo.id }
        : { status: 'error', repoId: repo.id }
    }
    const hasEffectiveSetup = hasEffectiveSetupCommand(repo, hooksResult)
    if (hasEffectiveSetup) {
      return {
        status: 'ok',
        repoId: repo.id,
        hasEffectiveSetup: true,
        hasSharedHooks: hooksResult.hasHooks,
        candidate: null
      }
    }

    const candidates = await inspectImports()
    if (signal?.aborted) {
      return null
    }
    return {
      status: 'ok',
      repoId: repo.id,
      hasEffectiveSetup: false,
      hasSharedHooks: hooksResult.hasHooks,
      candidate: candidates[0] ?? null
    }
  } catch (error) {
    if (signal?.aborted) {
      return null
    }
    if (isRuntimeScopeForbiddenError(error)) {
      return { status: 'forbidden', repoId: repo.id }
    }
    console.warn('[setup-script-prompt] Failed to inspect setup scripts:', error)
    return { status: 'error', repoId: repo.id }
  }
}

export function ignoresSharedSetupScripts(repo: Pick<Repo, 'hookSettings'>): boolean {
  const localSetup = repo.hookSettings?.scripts?.setup?.trim()
  return (
    resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
      hasLocalScript: Boolean(localSetup)
    }) === 'local-only'
  )
}

export function getSetupScriptPromptDismissalKey(repoHostIdentity: string): string {
  return `${SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX}${repoHostIdentity}`
}

/** The repo of a dismissal key, host-qualified (`<host>\0<repoId>`) or legacy bare. */
export function getSetupScriptPromptDismissalRepoId(entry: string): string {
  const identity = entry.slice(SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX.length)
  return identity.slice(identity.indexOf('\0') + 1)
}

export function getRecipeSetupScriptPromptDismissalKey(sourceRepoId: string): string {
  return `${RECIPE_DISMISSAL_PREFIX}${sourceRepoId}`
}

function localSourceIdentity(repoId: string): string {
  return getRepoHostIdentityForParts(repoId, LOCAL_EXECUTION_HOST_ID)
}

export function isSetupScriptPromptDismissed(
  repoHostIdentity: string,
  dismissedEntries: readonly string[],
  recipeSourceRepoId?: string
): boolean {
  if (dismissedEntries.includes(getSetupScriptPromptDismissalKey(repoHostIdentity))) {
    return true
  }
  // Recipe workspaces inherit the local dismissal. Dismissing on a VM leaves the local card alone.
  return Boolean(
    recipeSourceRepoId &&
    (dismissedEntries.includes(getRecipeSetupScriptPromptDismissalKey(recipeSourceRepoId)) ||
      dismissedEntries.includes(
        getSetupScriptPromptDismissalKey(localSourceIdentity(recipeSourceRepoId))
      ))
  )
}

function isUnchangedDismissalList(
  value: unknown,
  next: readonly string[]
): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length === next.length &&
    value.every((entry, index) => entry === next[index])
  )
}

export function filterSetupScriptPromptDismissalsToValidRepos(
  value: unknown,
  validRepoHostIdentities: Set<string>
): readonly string[] {
  const unambiguousIdentityByRepoId = new Map<string, string | null>()
  for (const identity of validRepoHostIdentities) {
    const separatorIndex = identity.indexOf('\0')
    const repoId = separatorIndex !== -1 ? identity.slice(separatorIndex + 1) : identity
    unambiguousIdentityByRepoId.set(
      repoId,
      unambiguousIdentityByRepoId.has(repoId) ? null : identity
    )
  }

  const next: string[] = []
  for (const entry of sanitizeSetupScriptPromptDismissals(value)) {
    if (entry.startsWith(RECIPE_DISMISSAL_PREFIX)) {
      if (
        validRepoHostIdentities.has(localSourceIdentity(getSetupScriptPromptDismissalRepoId(entry)))
      ) {
        next.push(entry)
      }
      continue
    }
    const repoHostIdentity = entry.slice(SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX.length)
    const validIdentity = validRepoHostIdentities.has(repoHostIdentity)
      ? repoHostIdentity
      : unambiguousIdentityByRepoId.get(repoHostIdentity)
    if (validIdentity) {
      const validEntry = getSetupScriptPromptDismissalKey(validIdentity)
      if (!next.includes(validEntry)) {
        next.push(validEntry)
      }
    }
  }
  // No-op pruning must return the original array for Object.is subscribers on every catalog refresh; sanitize always allocates, even for valid/empty input.
  if (isUnchangedDismissalList(value, next)) {
    return value
  }
  return next
}

export function sanitizeSetupScriptPromptDismissals(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return []
  }

  const next: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.startsWith(SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX)) {
      continue
    }
    if (!next.includes(entry)) {
      next.push(entry)
    }
  }
  return next
}

export function buildImportedHookSettings(
  repo: Repo,
  candidate: SetupScriptImportCandidate,
  hasSharedHooks: boolean
): RepoHookSettings {
  const defaults = getDefaultRepoHookSettings()
  const current = repo.hookSettings
  return {
    ...defaults,
    ...current,
    setupRunPolicy: current?.setupRunPolicy ?? defaults.setupRunPolicy,
    // Imported local commands need authority unless a shared hook exists, in which case run-both preserves it.
    commandSourcePolicy:
      current?.commandSourcePolicy === 'local-only'
        ? 'local-only'
        : hasSharedHooks
          ? 'run-both'
          : 'local-only',
    scripts: {
      ...defaults.scripts,
      ...current?.scripts,
      setup: candidate.setup,
      archive: candidate.archive ?? current?.scripts?.archive ?? defaults.scripts.archive
    }
  }
}

export type DetectedSetupPreviewContent = {
  setup: string
  archive: string | null
  editable: boolean
  skippedFields: readonly string[]
}

// Mirrors what buildImportedHookSettings saves; only package-manager guesses are editable before saving.
export function getDetectedSetupPreviewContent(
  candidate: SetupScriptImportCandidate,
  packageManagerSetupDraft: string
): DetectedSetupPreviewContent {
  const editable = candidate.provider === 'package-manager'
  return {
    setup: editable ? packageManagerSetupDraft : candidate.setup,
    archive: candidate.archive ?? null,
    editable,
    skippedFields: candidate.unsupportedFields ?? []
  }
}

// Product names stay as detected; descriptive labels translate by provider.
function candidateLabel(candidate: SetupScriptImportCandidate, t: Translate = translate): string {
  if (candidate.provider === 'codex') {
    return t('setupScriptPrompt.candidateLabels.codexEnvironment', 'Codex environment')
  }
  if (candidate.provider === 'package-manager') {
    return t('setupScriptPrompt.candidateLabels.packageManager', 'package manager')
  }
  return candidate.label
}

export function formatCandidateSource(
  candidate: SetupScriptImportCandidate,
  t?: Translate
): string {
  const label = candidateLabel(candidate, t)
  const [primaryFile, ...remainingFiles] = candidate.files
  if (!primaryFile) {
    return label
  }
  return remainingFiles.length > 0
    ? `${label} (${primaryFile} +${remainingFiles.length})`
    : `${label} (${primaryFile})`
}

// Show matched filenames as provenance: one name, two with and, or first +N more; never substitute provider labels.
export function formatCandidateProvenance(candidate: SetupScriptImportCandidate): string | null {
  if (candidate.provider === 'package-manager') {
    const lockfile = candidate.files.find((file) => file !== 'package.json')
    if (lockfile) {
      return lockfile
    }
  }
  const [primaryFile, secondaryFile, ...rest] = candidate.files
  if (!primaryFile) {
    return null
  }
  if (!secondaryFile) {
    return primaryFile
  }
  if (rest.length === 0) {
    return translate('auto.runtime.repoHooks.candidateProvenanceTwo', '{{first}} and {{second}}', {
      first: primaryFile,
      second: secondaryFile
    })
  }
  return translate('auto.runtime.repoHooks.candidateProvenanceMore', '{{first}} +{{count}} more', {
    first: primaryFile,
    count: rest.length + 1
  })
}
