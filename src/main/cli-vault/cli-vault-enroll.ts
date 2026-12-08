import os from 'node:os'
import {
  CLI_VAULT_MAX_TIMEOUT_MS,
  validateCliVaultCustomConfig,
  type CliVaultCustomConfig,
  type CliVaultEntry,
  type CliVaultImportInput,
  type CliVaultProviderId,
  type CliVaultSaveResult
} from '../../shared/cli-vault/cli-vault-types'
import {
  getCliVaultProviderSpec,
  inheritedAuthEnvVarsForProvider
} from '../../shared/cli-vault/cli-vault-providers'
import {
  collectCredentialFilesFromDir,
  secureDeleteHostCredentialFiles,
  withMaterializedCliBundle
} from './cli-vault-materializer'
import type { CliVaultBundleFiles } from './cli-vault-file'
import {
  emitCliVaultSignInProgress,
  ensureGitHubTokensCaptured,
  extractOAuthDevicePrompt,
  type CliVaultSignInProgress
} from './cli-vault-enroll-helpers'
import { execIsolatedCli } from './cli-vault-exec'
import type { CliVaultRunnerDeps } from './cli-vault-runner'

export {
  execIsolatedCli,
  type IsolatedExecOptions,
  type IsolatedExecResult
} from './cli-vault-exec'
export {
  subscribeCliVaultSignInProgress,
  type CliVaultSignInProgress
} from './cli-vault-enroll-helpers'

async function fetchGitHubKeyringToken(
  configDir: string,
  hostname: string
): Promise<string | null> {
  const res = await execIsolatedCli(
    'gh',
    ['auth', 'token', '--hostname', hostname],
    { GH_CONFIG_DIR: configDir, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    os.homedir(),
    15_000,
    { stripEnvKeys: inheritedAuthEnvVarsForProvider('gh') }
  )
  if (!res.ok || res.exitCode !== 0) {
    return null
  }
  const token = res.stdout.toString('utf8').trim()
  return token.length > 0 ? token : null
}

async function collectNativeHostCredentials(
  provider: CliVaultProviderId,
  customConfig?: CliVaultCustomConfig
) {
  if (provider === 'custom') {
    const err = validateCliVaultCustomConfig(customConfig)
    if (err) {
      return { ok: false as const, reason: 'invalid' as const, message: err }
    }
  }
  const spec = getCliVaultProviderSpec(provider, customConfig)
  const nativeDir = spec.resolveNativeConfigDir(os.homedir(), process.env, process.platform)
  const collected = await collectCredentialFilesFromDir(nativeDir, provider, customConfig)
  if (!collected.ok) {
    return {
      ok: false as const,
      reason: 'invalid' as const,
      message:
        collected.reason === 'not-found'
          ? `No ${spec.displayName} credentials found in ${nativeDir}. Sign in first.`
          : collected.message
    }
  }
  let files: CliVaultBundleFiles = collected.files
  const originalFileKeys = Object.keys(files)
  if (provider === 'gh') {
    const captured = await ensureGitHubTokensCaptured(files, (hostname) =>
      fetchGitHubKeyringToken(nativeDir, hostname)
    )
    if (!captured.ok) {
      return { ok: false as const, reason: 'invalid' as const, message: captured.message }
    }
    files = captured.files
  }
  if (Object.keys(files).length === 0) {
    return {
      ok: false as const,
      reason: 'invalid' as const,
      message: `No ${spec.displayName} credentials found in ${nativeDir}. Sign in first.`
    }
  }
  return {
    ok: true as const,
    spec,
    nativeDir,
    files,
    originalFileKeys,
    sourceKind: collected.sourceKind
  }
}

function appendEnrollAudit(
  deps: Pick<CliVaultRunnerDeps, 'audit' | 'now'>,
  entry: CliVaultEntry,
  action: 'cli-import' | 'cli-signin',
  result: string
): Promise<boolean> {
  return deps.audit.append({
    at: deps.now(),
    entryId: entry.id,
    profileName: entry.name,
    provider: entry.provider,
    caller: { kind: 'desktop', id: null, verified: true },
    action,
    approval: 'dialog',
    result
  })
}

async function finalizeHostImport(
  deps: Pick<CliVaultRunnerDeps, 'audit' | 'now'>,
  saved: Extract<CliVaultSaveResult, { ok: true }>,
  nativeDir: string,
  originalFileKeys: readonly string[],
  removeSourceAfterImport: boolean | undefined
): Promise<CliVaultSaveResult> {
  let auditResult = 'imported'
  let warning: string | undefined
  if (removeSourceAfterImport) {
    const deletion = await secureDeleteHostCredentialFiles(nativeDir, originalFileKeys)
    if (deletion.symlinkedRoot) {
      auditResult = 'imported-source-delete-incomplete'
      warning = `Credentials were sealed into the vault, but ${nativeDir} was a symlink; only the symlink was removed and the original credential files at its target remain.`
    } else if (!deletion.removedAll) {
      auditResult = 'imported-source-delete-failed'
      warning = `Credentials were sealed into the vault, but the original files could not be removed from ${nativeDir}.`
    } else if (deletion.unwipedPaths.length > 0) {
      auditResult = 'imported-source-unzeroed'
      warning = `Credentials were sealed and unlinked from ${nativeDir}, but some entries could not be overwritten in place (hard-linked, symlinked, or overwrite failed): ${deletion.unwipedPaths.join(', ')}.`
    } else {
      auditResult = 'imported-and-wiped-source'
    }
  }
  await appendEnrollAudit(deps, saved.entry, 'cli-import', auditResult)
  return warning ? { ...saved, warning } : saved
}

type EnrollDeps = Pick<CliVaultRunnerDeps, 'store' | 'audit' | 'now'>

/** Human-only host import: seals native CLI credentials from `$HOME` into the vault. */
export async function importHostCliProfile(
  deps: EnrollDeps,
  input: CliVaultImportInput
): Promise<CliVaultSaveResult> {
  const collected = await collectNativeHostCredentials(input.provider, input.customConfig)
  if (!collected.ok) {
    return collected
  }
  const customConfig =
    input.provider === 'custom' && input.customConfig
      ? { ...input.customConfig, sourceKind: collected.sourceKind }
      : input.customConfig
  const saved = await deps.store.upsertBundle({
    ...input,
    accountLabel: input.accountLabel?.trim() || `${collected.spec.displayName} (${input.name})`,
    customConfig,
    files: collected.files
  })
  return saved.ok
    ? finalizeHostImport(
        deps,
        saved,
        collected.nativeDir,
        collected.originalFileKeys,
        input.removeSourceAfterImport
      )
    : saved
}

/** Re-imports fresh credentials from `$HOME` into an existing vaulted profile by id. */
export async function resyncHostCliProfile(
  deps: EnrollDeps,
  id: string,
  removeSourceAfterImport = false
): Promise<CliVaultSaveResult> {
  const list = await deps.store.list()
  if (!list.ok) {
    return list
  }
  const entry = list.value.find((candidate) => candidate.id === id)
  if (!entry) {
    return { ok: false, reason: 'not-found' }
  }
  const collected = await collectNativeHostCredentials(entry.provider, entry.customConfig)
  if (!collected.ok) {
    return collected
  }
  const saved = await deps.store.resyncBundle({
    id: entry.id,
    expectedProvider: entry.provider,
    expectedCustomConfig: entry.customConfig,
    files: collected.files,
    sourceKind: collected.sourceKind
  })
  return saved.ok
    ? finalizeHostImport(
        deps,
        saved,
        collected.nativeDir,
        collected.originalFileKeys,
        removeSourceAfterImport
      )
    : saved
}

/** Human-only OAuth sign-in inside an isolated ephemeral directory, then seals into the vault. */
export async function signInCliProfile(
  deps: EnrollDeps,
  input: Omit<CliVaultImportInput, 'removeSourceAfterImport'> & {
    onProgress?: (event: CliVaultSignInProgress) => void
  }
): Promise<CliVaultSaveResult> {
  if (input.provider === 'custom') {
    const message =
      'Custom CLIs must be signed in natively first, then imported from your home folder.'
    return { ok: false, reason: 'invalid', message }
  }
  const spec = getCliVaultProviderSpec(input.provider)
  let capturedFiles: CliVaultBundleFiles = {}
  const existing = await deps.store.byName(input.name.trim())
  const existingBundle = existing.ok
    ? await deps.store.readBundleWithEntry(existing.value.id)
    : null
  const initialFiles: CliVaultBundleFiles = existingBundle?.ok ? existingBundle.value.files : {}

  const loginArgs = [...(input.defaultArgs ?? []), ...spec.loginArgs]
  const execOutcome = await withMaterializedCliBundle(input.provider, initialFiles, async (ctx) => {
    const res = await execIsolatedCli(
      spec.binary,
      loginArgs,
      ctx.env,
      os.homedir(),
      CLI_VAULT_MAX_TIMEOUT_MS,
      {
        stripEnvKeys: inheritedAuthEnvVarsForProvider(input.provider),
        onOutputChunk: (stream, chunk) => {
          const text = chunk.toString('utf8')
          const event: CliVaultSignInProgress = {
            profileName: input.name,
            provider: input.provider,
            stream,
            text,
            ...extractOAuthDevicePrompt(text)
          }
          input.onProgress?.(event)
          emitCliVaultSignInProgress(event)
        }
      }
    )
    if (!res.ok) {
      return { ok: false as const, message: res.detail }
    }
    if (res.exitCode !== 0) {
      return {
        ok: false as const,
        message: `${spec.displayName} sign-in exited with code ${res.exitCode}.`
      }
    }
    const collected = await collectCredentialFilesFromDir(ctx.configDir, input.provider)
    if (!collected.ok) {
      return { ok: false as const, message: collected.message }
    }
    let files = collected.files
    if (input.provider === 'gh') {
      const ensured = await ensureGitHubTokensCaptured(files, (hostname) =>
        fetchGitHubKeyringToken(ctx.configDir, hostname)
      )
      if (!ensured.ok) {
        return { ok: false as const, message: ensured.message }
      }
      files = ensured.files
    }
    capturedFiles = files
    return { ok: true as const }
  })

  if (!execOutcome.ok) {
    return { ok: false, reason: 'invalid', message: execOutcome.message }
  }
  if (Object.keys(capturedFiles).length === 0) {
    return {
      ok: false,
      reason: 'invalid',
      message: `${spec.displayName} sign-in finished but produced no credential files to seal.`
    }
  }

  const saved = await deps.store.upsertBundle({
    ...input,
    accountLabel: input.accountLabel?.trim() || `${spec.displayName} (${input.name})`,
    files: capturedFiles
  })
  if (saved.ok) {
    await appendEnrollAudit(deps, saved.entry, 'cli-signin', 'signed-in')
  }
  return saved
}
