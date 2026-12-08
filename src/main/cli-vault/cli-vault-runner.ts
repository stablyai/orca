import type {
  CliVaultAuditApproval,
  CliVaultAuditRecord,
  CliVaultListResult,
  CliVaultRunResult
} from '../../shared/cli-vault/cli-vault-types'
import { classifyCliCommand } from '../../shared/cli-vault/cli-vault-policy'
import { getCliVaultProviderSpec } from '../../shared/cli-vault/cli-vault-providers'
import { rememberKnownSecretValue } from '../../shared/observability/known-secret-values'
import type { Project } from '../../shared/project/project-types'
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
import { buildCliVaultApprovalPrompt, cliVaultAgentView } from './cli-vault-approval-prompt'
import { executeAdmittedCliRun } from './cli-vault-runner-exec'
import { checkCliVaultScope, loadLocalProjectsFallback } from './cli-vault-scope-check'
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
  listProjects?: () => readonly Project[]
}

export function defaultCliVaultRunnerDeps(): CliVaultRunnerDeps {
  return {
    store: cliVaultStore(),
    audit: cliVaultAuditLog(),
    decide: decideAgentSecretUse,
    rememberSecret: rememberKnownSecretValue,
    now: Date.now,
    listProjects: loadLocalProjectsFallback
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
    const isMissing = found.reason === 'not-found'
    await deps.audit.append({
      at: deps.now(),
      entryId: null,
      profileName: input.profile.slice(0, 64),
      provider: 'unknown',
      caller: audited,
      action: 'cli-run',
      approval: 'none',
      result: isMissing ? 'no_profile' : 'vault_unavailable'
    })
    return isMissing
      ? {
          status: 'no_profile',
          detail: `No vaulted CLI profile named "${input.profile}". Run \`orca cli list\`.`
        }
      : {
          status: 'failed',
          detail: 'Orca could not read its CLI vault.'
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

  const projects = deps.listProjects ? deps.listProjects() : []
  const scopeCheck = await checkCliVaultScope(entry.scope, input.cwd, projects)
  if (!scopeCheck.allowed) {
    await deps.audit.append({
      at: deps.now(),
      entryId: entry.id,
      profileName: entry.name,
      provider: entry.provider,
      caller: audited,
      action: 'cli-run',
      approval: 'none',
      result: 'scope_denied'
    })
    return { status: 'denied', detail: scopeCheck.reason }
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

  const admissionProjects = deps.listProjects ? deps.listProjects() : []
  const admissionScope = await checkCliVaultScope(entry.scope, input.cwd, admissionProjects)
  if (!admissionScope.allowed) {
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
      result: 'scope_denied'
    })
    return { status: 'denied', detail: admissionScope.reason }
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
    () =>
      executeAdmittedCliRun({
        store: deps.store,
        rememberSecret: deps.rememberSecret,
        approvedEntry: entry,
        binary: spec.binary,
        fullArgs,
        classification: classification.kind,
        enforceLimit,
        cwd: admissionScope.resolvedCwd ?? input.cwd,
        timeoutMs: input.timeoutMs
      })
  )

  if (!recorded.recorded) {
    return { status: 'failed', detail: NOT_RECORDED_DETAIL }
  }

  const { result: finalResult, auditResult } = recorded.value
  await deps.audit.append({
    ...baseAudit,
    at: deps.now(),
    result:
      auditResult ??
      (finalResult.status === 'ok' ? `exit:${finalResult.exitCode}` : finalResult.status)
  })
  return finalResult
}
