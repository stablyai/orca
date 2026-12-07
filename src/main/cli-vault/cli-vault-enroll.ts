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
import type { VaultScope } from '../../shared/agent-secrets/vault-scope'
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

/**
 * Human-only operation (called from Settings IPC, never RPC): imports an existing native CLI
 * login from the user's home directory, seals all credential files into Orca's encrypted vault,
 * and optionally shreds the plaintext originals from `$HOME`.
 */
export async function importHostCliProfile(
  deps: Pick<CliVaultRunnerDeps, 'store' | 'audit' | 'now'>,
  input: CliVaultImportInput
): Promise<CliVaultSaveResult> {
  if (input.provider === 'custom') {
    const err = validateCliVaultCustomConfig(input.customConfig)
    if (err) {
      return { ok: false, reason: 'invalid', message: err }
    }
  }
  const spec = getCliVaultProviderSpec(input.provider, input.customConfig)
  const nativeDir = spec.resolveNativeConfigDir(os.homedir(), process.env, process.platform)
  const collected = await collectCredentialFilesFromDir(
    nativeDir,
    input.provider,
    input.customConfig
  )
  if (!collected.ok) {
    return {
      ok: false,
      reason: 'invalid',
      message:
        collected.reason === 'not-found'
          ? `No ${spec.displayName} credentials found in ${nativeDir}. Sign in first.`
          : collected.message
    }
  }
  let files: CliVaultBundleFiles = collected.files
  const originalFileKeys = Object.keys(files)
  if (input.provider === 'gh') {
    const captured = await ensureGitHubTokensCaptured(files, (hostname) =>
      fetchGitHubKeyringToken(nativeDir, hostname)
    )
    if (!captured.ok) {
      return { ok: false, reason: 'invalid', message: captured.message }
    }
    files = captured.files
  }
  if (Object.keys(files).length === 0) {
    return {
      ok: false,
      reason: 'invalid',
      message: `No ${spec.displayName} credentials found in ${nativeDir}. Sign in first.`
    }
  }
  const customConfig =
    input.provider === 'custom' && input.customConfig
      ? { ...input.customConfig, sourceKind: collected.sourceKind }
      : input.customConfig

  const saved = await deps.store.upsertBundle({
    name: input.name,
    provider: input.provider,
    accountLabel: input.accountLabel?.trim() || `${spec.displayName} (${input.name})`,
    defaultArgs: input.defaultArgs,
    accessMode: input.accessMode ?? 'allow-readonly',
    dailyLimit: input.dailyLimit,
    scope: input.scope,
    customConfig,
    files
  })
  if (!saved.ok) {
    return saved
  }
  let auditResult = 'imported'
  let warning: string | undefined
  if (input.removeSourceAfterImport) {
    const deletion = await secureDeleteHostCredentialFiles(nativeDir, originalFileKeys)
    if (deletion.removedAll) {
      auditResult = 'imported-and-wiped-source'
    } else {
      auditResult = 'imported-source-delete-failed'
      warning = `Credentials were sealed into the vault, but the original files could not be removed from ${nativeDir}.`
    }
  }
  await deps.audit.append({
    at: deps.now(),
    entryId: saved.entry.id,
    profileName: saved.entry.name,
    provider: saved.entry.provider,
    caller: { kind: 'desktop', id: null, verified: true },
    action: 'cli-import',
    approval: 'dialog',
    result: auditResult
  })
  return warning ? { ...saved, warning } : saved
}

/** Re-imports fresh credentials from `$HOME` into an existing vaulted profile by id. */
export async function resyncHostCliProfile(
  deps: Pick<CliVaultRunnerDeps, 'store' | 'audit' | 'now'>,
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
  return importHostCliProfile(deps, {
    name: entry.name,
    provider: entry.provider,
    accountLabel: entry.accountLabel,
    defaultArgs: entry.defaultArgs,
    accessMode: entry.accessMode,
    dailyLimit: entry.dailyLimit,
    scope: entry.scope,
    customConfig: entry.customConfig,
    removeSourceAfterImport
  })
}

/**
 * Human-only OAuth sign-in (called from Settings IPC, never RPC): launches the CLI's browser
 * OAuth login inside an isolated ephemeral directory, seals the resulting credentials directly
 * into the encrypted vault, and shreds the ephemeral directory on completion.
 */
export async function signInCliProfile(
  deps: Pick<CliVaultRunnerDeps, 'store' | 'audit' | 'now'>,
  input: {
    name: string
    provider: CliVaultProviderId
    accountLabel?: string
    defaultArgs?: string[]
    accessMode?: CliVaultEntry['accessMode']
    dailyLimit?: number | null
    scope?: VaultScope
    customConfig?: CliVaultCustomConfig
    onProgress?: (event: CliVaultSignInProgress) => void
  }
): Promise<CliVaultSaveResult> {
  if (input.provider === 'custom') {
    return {
      ok: false,
      reason: 'invalid',
      message: 'Custom CLIs must be signed in natively first, then imported from your home folder.'
    }
  }
  const spec = getCliVaultProviderSpec(input.provider)
  let capturedFiles: CliVaultBundleFiles = {}

  const existing = await deps.store.byName(input.name.trim())
  let initialFiles: CliVaultBundleFiles = {}
  if (existing.ok) {
    const bundle = await deps.store.readBundleWithEntry(existing.value.id)
    if (bundle.ok) {
      initialFiles = bundle.value.files
    }
  }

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
    name: input.name,
    provider: input.provider,
    accountLabel: input.accountLabel?.trim() || `${spec.displayName} (${input.name})`,
    defaultArgs: input.defaultArgs,
    accessMode: input.accessMode ?? 'allow-readonly',
    dailyLimit: input.dailyLimit,
    scope: input.scope,
    files: capturedFiles
  })
  if (saved.ok) {
    await deps.audit.append({
      at: deps.now(),
      entryId: saved.entry.id,
      profileName: saved.entry.name,
      provider: saved.entry.provider,
      caller: { kind: 'desktop', id: null, verified: true },
      action: 'cli-signin',
      approval: 'dialog',
      result: 'signed-in'
    })
  }
  return saved
}
