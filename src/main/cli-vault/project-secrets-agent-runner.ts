/**
 * Sealed project secrets runner (`orca secrets list` & `orca secrets run`):
 * Lets agents discover which project secrets exist (never their values) and run approved commands
 * with those secrets injected in memory by Orca main — replacing plaintext `.env` files while
 * keeping secret values out of agent environments and transcripts.
 */
import { scrubApiKeyBytes } from '../../shared/api-keys/api-key-scrub'
import { formatCliCommandForApproval } from '../../shared/cli-vault/cli-vault-policy'
import {
  CLI_VAULT_DEFAULT_TIMEOUT_MS,
  CLI_VAULT_MAX_TIMEOUT_MS
} from '../../shared/cli-vault/cli-vault-types'
import {
  redactKnownSecretValues,
  rememberKnownSecretValue
} from '../../shared/observability/known-secret-values'
import type {
  ProjectSecretAgentItem,
  ProjectSecretsListResult,
  ProjectSecretsRunResult
} from '../../shared/cli-vault/project-secrets-agent-types'
export type { ProjectSecretAgentItem, ProjectSecretsListResult, ProjectSecretsRunResult }
import { getHostProjectSecretBindingStore } from '../credentials/project-secrets/host-project-secret-binding-store'
import { mergeSecretDeclarations } from '../credentials/project-secrets/project-runtime-secret-env'
import {
  mergeLayeredPlainAndSecretEnv,
  readGlobalSecretsSafe,
  resolveLayeredPlainEnvVarsWithSpecificity,
  resolveLayeredSecrets,
  selectMatchingScopedDeclarations
} from '../credentials/project-secrets/scoped-secret-resolution'
import {
  GLOBAL_SECRETS_PROJECT_ID,
  scopedSecretBindingKey
} from '../../shared/project/secrets/secret-scope-matching'
import { decideAgentSecretUse } from '../agent-secrets/agent-secret-approval'
import type { AgentSecretDecision, AgentSecretPrompt } from '../agent-secrets/agent-secret-caller'
import {
  newSealedAuditUseId,
  recordBeforeUse,
  SEALED_AUDIT_STARTED
} from '../agent-secrets/sealed-audit-log'
import type { Project } from '../../shared/project/project-types'
import { browserPasswordAgentAuditCaller } from '../browser-passwords/browser-password-agent-access-rule'
import { cliVaultAuditLog } from './cli-vault-audit-log'
import { execIsolatedCli } from './cli-vault-enroll'
import type { CliVaultAgentCaller } from './cli-vault-runner'
import { projectRootsOf, resolveProjectForSecrets } from './project-secrets-project-match'

const PAIRED_DETAIL =
  'Project secret execution works only on this computer, not through a paired or remote Orca.'

export async function listProjectSecretsForAgent(
  projects: readonly Project[],
  caller: Pick<CliVaultAgentCaller, 'pairedDeviceId'>,
  params: { projectId?: string; repoId?: string; cwd?: string }
): Promise<ProjectSecretsListResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: PAIRED_DETAIL }
  }
  const globalCfg = await readGlobalSecretsSafe()
  const globalBindings =
    await getHostProjectSecretBindingStore().listSummaries(GLOBAL_SECRETS_PROJECT_ID)
  const globalBound = new Set(globalBindings.map((b) => b.name))
  const globalItems: ProjectSecretAgentItem[] = globalCfg.secretDeclarations.map((decl) => ({
    name: decl.name,
    ...(decl.description ? { description: decl.description } : {}),
    required: Boolean(decl.required),
    agentExposure: decl.agentExposure ?? 'direct',
    bound: globalBound.has(decl.name),
    scope: 'global'
  }))

  const project = resolveProjectForSecrets(projects, params.projectId, params.repoId, params.cwd)
  if (!project) {
    if (globalItems.length > 0) {
      return {
        status: 'ok',
        projectId: GLOBAL_SECRETS_PROJECT_ID,
        projectName: 'Global',
        secrets: globalItems
      }
    }
    return {
      status: 'no_project',
      detail: 'Could not identify the project. Pass `--project <id>`.'
    }
  }
  const declarations = mergeSecretDeclarations(project.config?.secretDeclarations, undefined)
  const matching = params.cwd
    ? selectMatchingScopedDeclarations(declarations, params.cwd, projectRootsOf(project))
    : declarations
  const bindings = await getHostProjectSecretBindingStore().listSummaries(project.id)
  const boundNames = new Set(bindings.map((b) => b.name))
  const projectItems: ProjectSecretAgentItem[] = matching.map((decl) => ({
    name: decl.name,
    ...(decl.description ? { description: decl.description } : {}),
    required: Boolean(decl.required),
    agentExposure: decl.agentExposure ?? 'direct',
    bound: boundNames.has(scopedSecretBindingKey(decl.name, decl.pathScope)),
    scope: decl.pathScope ? 'folder' : 'project',
    ...(decl.pathScope ? { pathScope: decl.pathScope } : {})
  }))
  return {
    status: 'ok',
    projectId: project.id,
    projectName: project.displayName,
    secrets: [...globalItems, ...projectItems]
  }
}

export async function runWithProjectSecretsForAgent(
  projects: readonly Project[],
  caller: CliVaultAgentCaller,
  params: {
    projectId?: string
    repoId?: string
    secretNames?: string[]
    command: string[]
    cwd: string
    timeoutMs?: number
  },
  overrides?: {
    decide?: (prompt: AgentSecretPrompt) => Promise<AgentSecretDecision>
  }
): Promise<ProjectSecretsRunResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: PAIRED_DETAIL }
  }
  const globalCfg = await readGlobalSecretsSafe()
  const project = resolveProjectForSecrets(projects, params.projectId, params.repoId, params.cwd)
  const projectId = project?.id ?? GLOBAL_SECRETS_PROJECT_ID
  const projectName = project?.displayName ?? 'Global'
  if (!project && globalCfg.secretDeclarations.length === 0) {
    return {
      status: 'no_project',
      detail: 'Could not identify the project. Pass `--project <id>`.'
    }
  }
  const declarations = project
    ? selectMatchingScopedDeclarations(
        mergeSecretDeclarations(project.config?.secretDeclarations, undefined),
        params.cwd,
        projectRootsOf(project)
      )
    : []
  const requestedSet =
    params.secretNames && params.secretNames.length > 0 ? new Set(params.secretNames) : null
  const selectedProject = requestedSet
    ? declarations.filter((d) => requestedSet.has(d.name))
    : declarations
  const selectedGlobal = requestedSet
    ? globalCfg.secretDeclarations.filter((d) => requestedSet.has(d.name))
    : globalCfg.secretDeclarations

  if (selectedProject.length === 0 && selectedGlobal.length === 0) {
    return {
      status: 'missing_secrets',
      detail: 'No matching project or global secrets are declared. Configure them in Settings.'
    }
  }

  const audited = browserPasswordAgentAuditCaller(caller.rpc, caller.agentSessionId, caller.bot)
  const decide = overrides?.decide ?? decideAgentSecretUse
  const cmdDisplay = formatCliCommandForApproval(params.command[0]!, params.command.slice(1))
  const secretNamesList = [
    ...new Set([...selectedGlobal.map((s) => s.name), ...selectedProject.map((s) => s.name)])
  ]

  const decision = await decide({
    touchIdReason: null,
    dialog: {
      type: 'question',
      title: `Run command with ${projectName} secrets?`,
      message: `An agent wants to run a command with ${secretNamesList.length} sealed secret(s).`,
      detail: [
        `Scope: ${projectName}`,
        `Secrets: ${secretNamesList.join(', ')}`,
        `Command: ${cmdDisplay}`,
        '',
        'Secrets are injected only into this child process in memory (never written to .env) and scrubbed from stdout/stderr.'
      ].join('\n'),
      buttons: ['Deny', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }
  })

  const audit = cliVaultAuditLog()
  if (!decision.allowed) {
    await audit.append({
      at: Date.now(),
      entryId: projectId,
      profileName: `project:${projectName}`,
      provider: 'unknown',
      caller: audited,
      action: 'cli-run',
      classification: 'mutating',
      commandSummary: `${params.command[0]} (${secretNamesList.join(',')})`.slice(0, 128),
      approval: 'declined',
      result: 'denied'
    })
    return {
      status: 'denied',
      detail: 'The user declined running this command with project secrets.'
    }
  }

  const useId = newSealedAuditUseId()
  const baseAudit = {
    at: Date.now(),
    entryId: projectId,
    profileName: `project:${projectName}`,
    provider: 'unknown' as const,
    caller: audited,
    action: 'cli-run' as const,
    classification: 'mutating' as const,
    commandSummary: `${params.command[0]} (${secretNamesList.join(',')})`.slice(0, 128),
    approval: decision.via,
    useId
  }

  const recorded = await recordBeforeUse(
    (line) => audit.append(line),
    [{ ...baseAudit, result: SEALED_AUDIT_STARTED }],
    async (): Promise<ProjectSecretsRunResult> => {
      const roots = project ? projectRootsOf(project) : []
      const resolved = await resolveLayeredSecrets({
        projectId,
        projectDeclarations: selectedProject,
        globalDeclarations: selectedGlobal,
        connectors: project?.config?.secretConnectors,
        stage: 'runtime',
        cwd: params.cwd,
        projectRoots: roots
      })
      const layeredPlain = resolveLayeredPlainEnvVarsWithSpecificity({
        globalEnvVars: globalCfg.envVars,
        projectEnvVars: project?.config?.envVars,
        scopedEnvVars: project?.config?.scopedEnvVars,
        cwd: params.cwd,
        projectRoots: roots
      })
      const unresolved = resolved.entries.filter(
        (entry) =>
          entry.required &&
          entry.status !== 'resolved' &&
          !Object.hasOwn(layeredPlain.env, entry.name)
      )
      if (unresolved.length > 0) {
        return {
          status: 'failed',
          detail: `Required secrets are not resolved: ${unresolved.map((e) => e.name).join(', ')}`
        }
      }
      const merged = mergeLayeredPlainAndSecretEnv(layeredPlain, resolved)
      const secretValues = merged.injectedSecretNames.map((name) => resolved.resolvedEnv[name]!)
      for (const value of secretValues) {
        rememberKnownSecretValue(value)
      }
      const timeoutMs = Math.min(
        Math.max(params.timeoutMs ?? CLI_VAULT_DEFAULT_TIMEOUT_MS, 5_000),
        CLI_VAULT_MAX_TIMEOUT_MS
      )
      const execResult = await execIsolatedCli(
        params.command[0]!,
        params.command.slice(1),
        merged.env,
        params.cwd,
        timeoutMs
      )
      if (!execResult.ok) {
        return { status: execResult.status, detail: execResult.detail }
      }
      return {
        status: 'ok',
        exitCode: execResult.exitCode,
        stdout: redactKnownSecretValues(
          scrubApiKeyBytes(execResult.stdout, secretValues).toString('utf8')
        ),
        stderr: redactKnownSecretValues(
          scrubApiKeyBytes(execResult.stderr, secretValues).toString('utf8')
        ),
        truncated: execResult.truncated,
        injectedNames: merged.injectedSecretNames
      }
    }
  )

  if (!recorded.recorded) {
    return {
      status: 'failed',
      detail: 'Orca could not write the sealed audit record, so the command did not run.'
    }
  }
  await audit.append({
    ...baseAudit,
    at: Date.now(),
    result:
      recorded.value.status === 'ok' ? `exit:${recorded.value.exitCode}` : recorded.value.status
  })
  return recorded.value
}
