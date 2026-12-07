import os from 'node:os'
import {
  CLI_VAULT_DEFAULT_TIMEOUT_MS,
  CLI_VAULT_MAX_TIMEOUT_MS,
  type CliVaultAuditApproval,
  type CliVaultAuditRecord,
  type CliVaultListResult,
  type CliVaultRunResult
} from '../../shared/cli-vault/cli-vault-types'
import { classifyCliCommand } from '../../shared/cli-vault/cli-vault-policy'
import { getCliVaultProviderSpec } from '../../shared/cli-vault/cli-vault-providers'
import { rememberKnownSecretValue } from '../../shared/observability/known-secret-values'
import {
  browserPasswordAgentAuditCaller,
  decideBrowserPasswordAgentAccess,
  type BrowserPasswordAgentBot
} from '../browser-passwords/browser-password-agent-access-rule'
import { decideAgentSecretUse } from '../agent-secrets/agent-secret-approval'
import type { AgentSecretDecision, AgentSecretPrompt } from '../agent-secrets/agent-secret-caller'
import {
  newSealedAuditUseId,
  recordBeforeUse,
  SEALED_AUDIT_STARTED
} from '../agent-secrets/sealed-audit-log'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { cliVaultAuditLog } from './cli-vault-audit-log'
import { execIsolatedCli } from './cli-vault-enroll'
import {
  collectCredentialFilesFromDir,
  extractAllSecretsFromBundle,
  withMaterializedCliBundle
} from './cli-vault-materializer'
import {
  buildCliVaultApprovalPrompt,
  cliVaultAgentView,
  scrubCliStreamBytes
} from './cli-vault-approval-prompt'
import { cliVaultStore, type CliVaultStore } from './cli-vault-store'

export type CliVaultAgentCaller = {
  rpc: RpcCallerIdentity | undefined
  agentSessionId: string | undefined
  bot: BrowserPasswordAgentBot
  pairedDeviceId: string | undefined
}

export type CliVaultRunnerDeps = {
  store: CliVaultStore
  audit: { append: (record: CliVaultAuditRecord) => Promise<boolean> }
  decide: (prompt: AgentSecretPrompt) => Promise<AgentSecretDecision>
  rememberSecret: (value: string) => void
  now: () => number
}

export function defaultCliVaultRunnerDeps(): CliVaultRunnerDeps {
  return {
    store: cliVaultStore(),
    audit: cliVaultAuditLog(),
    decide: decideAgentSecretUse,
    rememberSecret: rememberKnownSecretValue,
    now: Date.now
  }
}

const PAIRED_DETAIL =
  'CLI vault credentials work only on this computer, not through a paired or remote Orca.'

const NOT_RECORDED_DETAIL =
  'Orca could not write the sealed audit record, so the CLI command did not run.'

export async function listCliProfilesForAgent(
  deps: Pick<CliVaultRunnerDeps, 'store' | 'now'>,
  caller: Pick<CliVaultAgentCaller, 'pairedDeviceId'>
): Promise<CliVaultListResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: PAIRED_DETAIL }
  }
  const list = await deps.store.list()
  if (!list.ok) {
    return { status: 'failed', detail: 'Orca could not read its CLI vault.' }
  }
  return {
    status: 'ok',
    profiles: list.value
      .filter((entry) => entry.accessMode !== 'never')
      .map((entry) => cliVaultAgentView(entry, deps.now()))
  }
}

export type CliVaultRunInput = {
  profile: string
  args: string[]
  cwd?: string
  timeoutMs?: number
}

export async function runCliProfileForAgent(
  deps: CliVaultRunnerDeps,
  caller: CliVaultAgentCaller,
  input: CliVaultRunInput
): Promise<CliVaultRunResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: PAIRED_DETAIL }
  }
  const audited = browserPasswordAgentAuditCaller(caller.rpc, caller.agentSessionId, caller.bot)
  const found = await deps.store.byName(input.profile)
  if (!found.ok) {
    await deps.audit.append({
      at: deps.now(),
      entryId: null,
      profileName: input.profile.slice(0, 64),
      provider: 'unknown',
      caller: audited,
      action: 'cli-run',
      approval: 'none',
      result: 'no_profile'
    })
    return {
      status: 'no_profile',
      detail: `No vaulted CLI profile named "${input.profile}". Run \`orca cli list\`.`
    }
  }
  const entry = found.value
  if (entry.accessMode === 'never') {
    await deps.audit.append({
      at: deps.now(),
      entryId: entry.id,
      profileName: entry.name,
      provider: entry.provider,
      caller: audited,
      action: 'cli-run',
      approval: 'none',
      result: 'denied'
    })
    return {
      status: 'denied',
      detail: `Profile "${entry.name}" is disabled for agents in Settings > CLI vault.`
    }
  }

  const fullArgs = [...entry.defaultArgs, ...input.args]
  const classification = classifyCliCommand(entry.provider, fullArgs, entry.customConfig)
  if (classification.kind === 'denied') {
    await deps.audit.append({
      at: deps.now(),
      entryId: entry.id,
      profileName: entry.name,
      provider: entry.provider,
      caller: audited,
      action: 'cli-run',
      classification: 'denied',
      approval: 'none',
      result: 'blocked_secret_exfil'
    })
    return { status: 'blocked_secret_exfil', detail: classification.reason }
  }

  const spec = getCliVaultProviderSpec(entry.provider, entry.customConfig)
  const botRule = decideBrowserPasswordAgentAccess(entry.botAccess, audited)
  let approval: CliVaultAuditApproval = 'none'
  let enforceLimit = true

  if (classification.kind === 'readonly' && entry.accessMode === 'allow-readonly') {
    approval = 'readonly-rule'
  } else if (botRule === 'allow') {
    approval = 'allow-rule'
  } else {
    const decision = await deps.decide(
      buildCliVaultApprovalPrompt(entry, spec.binary, fullArgs, classification.kind, audited)
    )
    if (!decision.allowed) {
      await deps.audit.append({
        at: deps.now(),
        entryId: entry.id,
        profileName: entry.name,
        provider: entry.provider,
        caller: audited,
        action: 'cli-run',
        classification: classification.kind,
        commandSummary: classification.summary,
        approval: 'declined',
        result: 'denied'
      })
      return { status: 'denied', detail: 'The user declined this CLI command.' }
    }
    approval = decision.via
    enforceLimit = false
  }

  const counted = await deps.store.countUse(entry.id, enforceLimit)
  if (!counted.ok) {
    if (counted.reason === 'over-limit') {
      await deps.audit.append({
        at: deps.now(),
        entryId: entry.id,
        profileName: entry.name,
        provider: entry.provider,
        caller: audited,
        action: 'cli-run',
        classification: classification.kind,
        commandSummary: classification.summary,
        approval,
        result: 'daily_limit_reached'
      })
      return {
        status: 'daily_limit_reached',
        detail: `Profile "${entry.name}" reached its daily limit (${counted.limit}).`
      }
    }
    return { status: 'failed', detail: 'Orca could not update CLI usage count.' }
  }

  const useId = newSealedAuditUseId()
  const baseAudit: Omit<CliVaultAuditRecord, 'result'> = {
    at: deps.now(),
    entryId: entry.id,
    profileName: entry.name,
    provider: entry.provider,
    caller: audited,
    action: 'cli-run',
    classification: classification.kind,
    commandSummary: classification.summary,
    approval,
    useId
  }

  const recorded = await recordBeforeUse(
    (line) => deps.audit.append(line),
    [{ ...baseAudit, result: SEALED_AUDIT_STARTED }],
    async (): Promise<CliVaultRunResult> => {
      const bundle = await deps.store.readBundleWithEntry(entry.id)
      if (!bundle.ok) {
        return { status: 'failed', detail: `Could not unseal CLI profile "${entry.name}".` }
      }
      const timeoutMs = Math.min(
        Math.max(input.timeoutMs ?? CLI_VAULT_DEFAULT_TIMEOUT_MS, 5_000),
        CLI_VAULT_MAX_TIMEOUT_MS
      )
      const cwd = input.cwd || os.homedir()
      return withMaterializedCliBundle(
        entry.provider,
        bundle.value.files,
        async (ctx) => {
          for (const secret of ctx.secretValues) {
            deps.rememberSecret(secret)
          }
          const execResult = await execIsolatedCli(spec.binary, fullArgs, ctx.env, cwd, timeoutMs)
          if (!execResult.ok) {
            return { status: execResult.status, detail: execResult.detail }
          }
          const postSecrets = new Set(ctx.secretValues)
          const postFiles = await collectCredentialFilesFromDir(
            ctx.configDir,
            entry.provider,
            entry.customConfig
          )
          for (const secret of extractAllSecretsFromBundle(postFiles)) {
            postSecrets.add(secret)
            deps.rememberSecret(secret)
          }
          const secretList = [...postSecrets]
          return {
            status: 'ok',
            exitCode: execResult.exitCode,
            stdout: scrubCliStreamBytes(execResult.stdout, secretList),
            stderr: scrubCliStreamBytes(execResult.stderr, secretList),
            truncated: execResult.truncated,
            classification: classification.kind
          }
        },
        async (updatedFiles) => {
          await deps.store.refreshBundle(entry.id, updatedFiles)
        },
        entry.customConfig
      )
    }
  )

  if (!recorded.recorded) {
    return { status: 'failed', detail: NOT_RECORDED_DETAIL }
  }

  const finalResult = recorded.value
  await deps.audit.append({
    ...baseAudit,
    at: deps.now(),
    result: finalResult.status === 'ok' ? `exit:${finalResult.exitCode}` : finalResult.status
  })
  return finalResult
}
