import os from 'node:os'
import {
  CLI_VAULT_DEFAULT_TIMEOUT_MS,
  CLI_VAULT_MAX_TIMEOUT_MS,
  type CliVaultEntry,
  type CliVaultRunResult
} from '../../shared/cli-vault/cli-vault-types'
import { inheritedAuthEnvVarsForProvider } from '../../shared/cli-vault/cli-vault-providers'
import { scrubCliStreamBytes } from './cli-vault-approval-prompt'
import { execIsolatedCli } from './cli-vault-enroll'
import {
  collectCredentialFilesFromDir,
  extractAllSecretsFromBundle,
  withMaterializedCliBundle
} from './cli-vault-materializer'
import { isSameProfilePolicyAndBundle } from './cli-vault-scope-check'
import type { CliVaultStore } from './cli-vault-store'

const REFRESH_PERSIST_WARNING =
  'The CLI command completed, but Orca could not save rotated credentials back to the vault. Resync or sign in again before running another command.'

export type MaterializedRunParams = {
  store: CliVaultStore
  rememberSecret: (value: string) => void
  approvedEntry: CliVaultEntry
  binary: string
  fullArgs: readonly string[]
  classification: 'readonly' | 'mutating'
  enforceLimit: boolean
  cwd?: string
  timeoutMs?: number
}

export type MaterializedRunOutcome = {
  result: CliVaultRunResult
  auditResult?: string
}

export async function executeAdmittedCliRun(
  params: MaterializedRunParams
): Promise<MaterializedRunOutcome> {
  const { store, rememberSecret, approvedEntry, binary, fullArgs, classification, enforceLimit } =
    params
  try {
    const admitted = await store.admitAndCountUse(
      approvedEntry,
      enforceLimit,
      isSameProfilePolicyAndBundle
    )
    if (!admitted.ok) {
      if (admitted.reason === 'policy-changed') {
        return { result: { status: 'denied', detail: admitted.message } }
      }
      if (admitted.reason === 'over-limit') {
        return {
          result: {
            status: 'daily_limit_reached',
            detail: `Profile "${approvedEntry.name}" reached its daily limit (${admitted.limit}).`
          }
        }
      }
      return {
        result: {
          status: 'failed',
          detail: `Could not unseal or admit CLI profile "${approvedEntry.name}".`
        }
      }
    }
    const admittedEntry = admitted.value.entry

    const timeoutMs = Math.min(
      Math.max(params.timeoutMs ?? CLI_VAULT_DEFAULT_TIMEOUT_MS, 5_000),
      CLI_VAULT_MAX_TIMEOUT_MS
    )
    const cwd = params.cwd || os.homedir()
    const warnings: string[] = []
    let auditResult: string | undefined

    const runOutcome = await withMaterializedCliBundle(
      admittedEntry.provider,
      admitted.value.files,
      async (ctx) => {
        for (const secret of ctx.secretValues) {
          rememberSecret(secret)
        }
        const execResult = await execIsolatedCli(binary, fullArgs, ctx.env, cwd, timeoutMs, {
          secretValues: ctx.secretValues,
          stripEnvKeys: inheritedAuthEnvVarsForProvider(
            admittedEntry.provider,
            admittedEntry.customConfig
          )
        })
        if (!execResult.ok) {
          return { status: execResult.status, detail: execResult.detail }
        }
        const postSecrets = new Set(ctx.secretValues)
        const postCollected = await collectCredentialFilesFromDir(
          ctx.configDir,
          admittedEntry.provider,
          admittedEntry.customConfig
        )
        if (!postCollected.ok) {
          auditResult = `post_capture_failed:exit:${execResult.exitCode}`
          return {
            status: 'ok' as const,
            exitCode: execResult.exitCode,
            stdout: '',
            stderr: '',
            truncated: execResult.truncated,
            classification,
            outputWithheld: true,
            outputWithheldReason: postCollected.message,
            warning: `CLI command completed (exit ${execResult.exitCode}), but post-run credential capture failed so output was withheld for safety: ${postCollected.message}`
          }
        }
        for (const secret of extractAllSecretsFromBundle(postCollected.files)) {
          postSecrets.add(secret)
          rememberSecret(secret)
        }
        const secretList = [...postSecrets]
        return {
          status: 'ok' as const,
          exitCode: execResult.exitCode,
          stdout: scrubCliStreamBytes(execResult.stdout, secretList, execResult.truncated),
          stderr: scrubCliStreamBytes(execResult.stderr, secretList, execResult.truncated),
          truncated: execResult.truncated,
          classification
        }
      },
      async (updatedFiles) => {
        const refreshed = await store.refreshBundle(
          admittedEntry.id,
          updatedFiles,
          admitted.value.bundleRevision
        )
        if (!refreshed.ok && refreshed.reason !== 'stale') {
          warnings.push(REFRESH_PERSIST_WARNING)
        }
      },
      admittedEntry.customConfig,
      () => {
        warnings.push(REFRESH_PERSIST_WARNING)
      },
      (cleanup) => {
        warnings.push(
          `Temporary credential directory (${cleanup.dirPath}) could not be fully removed and was queued for retry: ${cleanup.error ?? 'unknown error'}`
        )
      }
    )

    let result: CliVaultRunResult = runOutcome
    if (warnings.length > 0) {
      if (runOutcome.status === 'ok') {
        const combined = [runOutcome.warning, ...warnings].filter(Boolean).join(' ')
        result = { ...runOutcome, warning: combined }
      } else {
        const combined = [runOutcome.detail, ...warnings].filter(Boolean).join(' ')
        result = { ...runOutcome, detail: combined }
      }
    }
    return { result, auditResult }
  } catch (error) {
    return {
      result: {
        status: 'failed',
        detail: `CLI vault execution encountered an unexpected error: ${String(error)}`
      }
    }
  }
}
