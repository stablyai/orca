import { spawnProcess } from '@orca/process-host'
import os from 'node:os'
import {
  CLI_VAULT_MAX_OUTPUT_BYTES,
  CLI_VAULT_MAX_TIMEOUT_MS,
  validateCliVaultCustomConfig,
  type CliVaultCustomConfig,
  type CliVaultEntry,
  type CliVaultImportInput,
  type CliVaultProviderId,
  type CliVaultSaveResult
} from '../../shared/cli-vault/cli-vault-types'
import { getCliVaultProviderSpec } from '../../shared/cli-vault/cli-vault-providers'
import {
  collectCredentialFilesFromDir,
  secureDeleteHostCredentialFiles,
  withMaterializedCliBundle
} from './cli-vault-materializer'
import type { VaultScope } from '../../shared/agent-secrets/vault-scope'
import type { CliVaultRunnerDeps } from './cli-vault-runner'

export type IsolatedExecResult =
  | { ok: true; exitCode: number; stdout: Buffer; stderr: Buffer; truncated: boolean }
  | { ok: false; status: 'timeout' | 'failed'; detail: string }

export async function execIsolatedCli(
  binary: string,
  args: readonly string[],
  env: Record<string, string>,
  cwd: string,
  timeoutMs: number
): Promise<IsolatedExecResult> {
  return new Promise((resolve) => {
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let totalBytes = 0
    let truncated = false
    let settled = false

    const child = spawnProcess({
      program: binary,
      args: [...args],
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    })

    const finish = (outcome: IsolatedExecResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(outcome)
    }

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore kill failures on already-exited processes.
      }
      finish({
        ok: false,
        status: 'timeout',
        detail: `CLI command timed out after ${Math.round(timeoutMs / 1000)}s.`
      })
    }, timeoutMs)

    const collect = (target: Buffer[], chunk: Buffer): void => {
      if (totalBytes >= CLI_VAULT_MAX_OUTPUT_BYTES) {
        truncated = true
        return
      }
      const remaining = CLI_VAULT_MAX_OUTPUT_BYTES - totalBytes
      if (chunk.byteLength > remaining) {
        target.push(chunk.subarray(0, remaining))
        totalBytes += remaining
        truncated = true
        return
      }
      target.push(chunk)
      totalBytes += chunk.byteLength
    }

    child.stdout?.on('data', (chunk: Buffer) => collect(stdoutChunks, Buffer.from(chunk)))
    child.stderr?.on('data', (chunk: Buffer) => collect(stderrChunks, Buffer.from(chunk)))
    child.on('error', (error: NodeJS.ErrnoException) => {
      const code = error.code ?? 'error'
      finish({
        ok: false,
        status: 'failed',
        detail:
          code === 'ENOENT'
            ? `CLI binary "${binary}" is not installed on this machine.`
            : `Failed to start "${binary}" (${code}).`
      })
    })
    child.on('close', (code) => {
      finish({
        ok: true,
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        truncated
      })
    })
  })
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
  const files = await collectCredentialFilesFromDir(nativeDir, input.provider, input.customConfig)
  if (Object.keys(files).length === 0) {
    return {
      ok: false,
      reason: 'invalid',
      message: `No ${spec.displayName} credentials found in ${nativeDir}. Sign in first.`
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
    customConfig: input.customConfig,
    files
  })
  if (!saved.ok) {
    return saved
  }
  if (input.removeSourceAfterImport) {
    await secureDeleteHostCredentialFiles(nativeDir, Object.keys(files))
  }
  await deps.audit.append({
    at: deps.now(),
    entryId: saved.entry.id,
    profileName: saved.entry.name,
    provider: saved.entry.provider,
    caller: { kind: 'desktop', id: null, verified: true },
    action: 'cli-import',
    approval: 'dialog',
    result: input.removeSourceAfterImport ? 'imported-and-wiped-source' : 'imported'
  })
  return saved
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
  let capturedFiles: Record<string, Buffer> = {}

  const existing = await deps.store.byName(input.name.trim())
  let initialFiles: Record<string, Buffer> = {}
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
      CLI_VAULT_MAX_TIMEOUT_MS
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
    capturedFiles = await collectCredentialFilesFromDir(ctx.configDir, input.provider)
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
