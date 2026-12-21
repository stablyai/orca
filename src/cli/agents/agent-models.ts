import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import { readAgentSessionUnavailable } from '../../shared/agent-session/failures/agent-session-availability'
import { installedAgentRefusal } from '../../shared/agent-launch/catalog/tui-agent-selection'
import {
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  AGENT_SESSION_MODEL_CATALOG_OBSERVATION_CAPABILITY
} from '../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'
import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { finishedListingIds } from '../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { getAgentSessionOptionLaunchCatalog } from '../../shared/agent-session/options/agent-session-option-catalog'
import {
  parseRoutableExecutionHostId,
  toSshExecutionHostId
} from '../../shared/execution-host/execution-host'
import { readOrchestrationCompatibilityEvidence } from '../../shared/orchestration/orchestration-compatibility-evidence'
import { isFloatingWorkspaceId } from '../../shared/workspace/identity/floating-workspace-worktree'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { printResult } from '../output/command-result-output'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import { RuntimeClientError } from '../runtime/connection/types'
import { getCallerWorkspaceIds } from '../workspace-selection/caller-host-worktree-selection'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'
import { parseCliAgent } from './agent-launch-request'
import { readInstalledAgents } from './installed-agents'

const CatalogHostStatus = z.object({
  runtimeId: z.string(),
  capabilities: z.array(z.string()).optional()
})

async function modelWorkspace({ flags, client, cwd }: HandlerContext) {
  let selector: string | undefined
  let callerHost: string | undefined
  if (flags.has('worktree')) {
    selector = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
  } else if (!client.isRemote && !isLaunchedByAnotherRuntime(process.env, client.userDataPath)) {
    const host = readOrchestrationCompatibilityEvidence(process.env)?.host
    if (getWslCallerDistro(cwd) || host?.kind === 'wsl') {
      throw new RuntimeClientError(
        'capability_unsupported',
        'To list models in WSL, query an Orca runtime running inside that distro.'
      )
    }
    if (process.env.ORCA_CLI_CWD && !host) {
      throw new RuntimeClientError(
        'worktree_execution_host_unresolved',
        'This forwarded shell did not identify its execution host. Pass --worktree with an exact workspace selector.'
      )
    }
    const id = getCallerWorkspaceIds().find((candidate) => !isFloatingWorkspaceId(candidate))
    if (host?.kind === 'ssh') {
      callerHost = toSshExecutionHostId(host.targetId)
      selector = id ? `id:${id}` : await resolveCurrentWorktreeSelector(cwd, client)
    } else if (id) {
      selector = `id:${id}`
    }
  }
  if (!selector) {
    return undefined
  }
  const response = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree: selector,
    matchFolderWorkspaces: true
  })
  const { worktree } = response.result
  if (
    !parseRoutableExecutionHostId(worktree.hostId) ||
    (callerHost && worktree.hostId !== callerHost)
  ) {
    throw new RuntimeClientError(
      'worktree_execution_host_unresolved',
      'Orca could not verify the execution host for this workspace. Check its address with orca worktree show.'
    )
  }
  return response
}

/** Set only by --refresh: the host must echo this ID on a listing it finished after the request began. */
type RefreshRequest = { requestId: string }

async function modelCatalogRequest(
  ctx: HandlerContext,
  agent: TuiAgent,
  refresh: RefreshRequest | undefined
) {
  const refreshParams = refresh ? { relist: true as const, requestId: refresh.requestId } : {}
  const workspace = await modelWorkspace(ctx)
  if (workspace) {
    const { worktree } = workspace.result
    return {
      method: 'preflight.agentModels',
      params: { agent, worktreeId: worktree.id, worktreeHostId: worktree.hostId, ...refreshParams },
      runtimeId: workspace._meta.runtimeId
    }
  }
  const { result, _meta } = await readInstalledAgents(ctx.client)
  const refusal = installedAgentRefusal(agent, result.agents, result.settings?.disabledTuiAgents)
  if (refusal) {
    throw new RuntimeClientError(refusal.code, refusal.message, refusal.data)
  }
  return {
    method: 'agentSession.modelCatalog',
    params: { agent, waitForListing: true, ...refreshParams },
    runtimeId: _meta.runtimeId
  }
}

function listedCatalog(agent: string, catalog: AgentSessionModelCatalogResult) {
  if (
    catalog.origin !== 'unknown' &&
    !catalog.waitExpired &&
    finishedListingIds(catalog)?.every((id) => id.trim())
  ) {
    return { agent, ...catalog }
  }
  const reason = readAgentSessionUnavailable(catalog.unavailable)?.reason
  const reasons = {
    cliMissing: 'The agent CLI is missing.',
    agentCommandNotRunnable: 'The configured agent command cannot run.',
    notSignedIn: 'The provider account is signed out.'
  }
  const message = catalog.waitExpired
    ? 'Timed out waiting for the provider to finish listing models. Try again.'
    : reason
      ? reasons[reason]
      : catalog.listingInProgress
        ? 'The model listing is still in progress. Try again.'
        : 'The provider did not return a model listing for this host and workspace.'
  throw new RuntimeClientError(
    catalog.waitExpired ? 'model_catalog_timeout' : 'model_catalog_unavailable',
    `${agent}: ${message}`,
    {
      agent,
      ...catalog
    }
  )
}

async function readModelCatalogResponse(
  client: HandlerContext['client'],
  method: string,
  params: Record<string, unknown>,
  runtimeId: string,
  refresh: RefreshRequest | undefined
) {
  const deadline = Date.now() + AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS
  const callOnce = (timeoutMs: number) =>
    client.call<AgentSessionModelCatalogResult>(method, params, {
      timeoutMs,
      requestSelection: {
        paramsForStatus: (raw) => {
          const status = CatalogHostStatus.safeParse(raw)
          if (
            !status.success ||
            !status.data.capabilities?.includes(AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY) ||
            (refresh &&
              !status.data.capabilities?.includes(
                AGENT_SESSION_MODEL_CATALOG_OBSERVATION_CAPABILITY
              ))
          ) {
            throw new RuntimeClientError(
              'incompatible_runtime',
              refresh
                ? 'Update Orca on the connected host to refresh provider model IDs.'
                : 'Update Orca on the connected host to discover provider model IDs.'
            )
          }
          if (status.data.runtimeId !== runtimeId) {
            throw new RuntimeClientError(
              'runtime_unavailable',
              'The connected Orca runtime changed after selecting the agent or workspace. Run the command again.'
            )
          }
          return params
        }
      }
    })
  let response = await callOnce(AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS)
  // Local IPC enables progress frames on agentSession.modelCatalog; follow them until settled or expired.
  let previousKey = JSON.stringify(response.result)
  for (
    let attempts = 0;
    method === 'agentSession.modelCatalog' &&
    response.result.listingInProgress &&
    !response.result.waitExpired &&
    attempts < 16;
    attempts += 1
  ) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      break
    }
    const started = Date.now()
    response = await callOnce(remaining)
    const nextKey = JSON.stringify(response.result)
    if (nextKey === previousKey && Date.now() - started < 25) {
      break
    }
    previousKey = nextKey
  }
  return response
}

function formatModelRow(row: { id: string; label: string; isDefault?: boolean }): string {
  return `${row.id}\t${row.label}${row.isDefault ? ' (default)' : ''}`
}

function supportsModelListing(agent: TuiAgent): boolean {
  return Boolean(
    getAgentSessionOptionLaunchCatalog(agent)?.supportsWorkerLaunchPreferences &&
    isNativeChatAgent(agent)
  )
}

function agentCatalogErrorMessage(agent: string, error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const prefix = `${agent}: `
  return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
}

type ListedAgentCatalog = ReturnType<typeof listedCatalog>
type AllAgentsModelEntry = ListedAgentCatalog | { agent: TuiAgent; models: []; error: string }

function formatAllAgentModels(entries: readonly AllAgentsModelEntry[]): string {
  if (entries.length === 0) {
    return 'No installed agents support listing models.'
  }
  return entries
    .map((entry) => {
      const body =
        'error' in entry
          ? `  (unavailable: ${entry.error})`
          : entry.models.length === 0
            ? '  (no models listed)'
            : entry.models.map((row) => `  ${formatModelRow(row)}`).join('\n')
      return `${entry.agent}\n${body}`
    })
    .join('\n\n')
}

async function listAllAgentModels(ctx: HandlerContext): Promise<void> {
  const { client, json } = ctx
  const workspace = await modelWorkspace(ctx)
  const installed = await readInstalledAgents(client, workspace?.result.worktree)
  const disabled = new Set(installed.result.settings?.disabledTuiAgents ?? [])
  const eligible = installed.result.agents.filter(
    (agent) => !disabled.has(agent) && supportsModelListing(agent)
  )
  const method = workspace ? 'preflight.agentModels' : 'agentSession.modelCatalog'
  const runtimeId = workspace ? workspace._meta.runtimeId : installed._meta.runtimeId
  const entries = await Promise.all(
    eligible.map(async (agent): Promise<AllAgentsModelEntry> => {
      const params = workspace
        ? {
            agent,
            worktreeId: workspace.result.worktree.id,
            worktreeHostId: workspace.result.worktree.hostId
          }
        : { agent, waitForListing: true }
      try {
        const response = await readModelCatalogResponse(
          client,
          method,
          params,
          runtimeId,
          undefined
        )
        return listedCatalog(agent, response.result)
      } catch (error) {
        if (
          error instanceof RuntimeClientError &&
          (error.code === 'method_not_found' ||
            error.code === 'incompatible_runtime' ||
            error.code === 'runtime_unavailable')
        ) {
          throw error
        }
        return { agent, models: [], error: agentCatalogErrorMessage(agent, error) }
      }
    })
  )
  printResult({ ...(workspace ?? installed), result: entries }, json, formatAllAgentModels)
}

export const AGENT_MODEL_HANDLERS: Record<string, CommandHandler> = {
  'agent models': async (ctx) => {
    const { flags, client, json } = ctx
    try {
      if (!flags.has('agent')) {
        if (flags.has('refresh')) {
          throw new RuntimeClientError('capability_unsupported', '--refresh needs --agent <id>.')
        }
        await listAllAgentModels(ctx)
        return
      }
      const agent = parseCliAgent(getRequiredStringFlag(flags, 'agent'))
      const refresh: RefreshRequest | undefined = flags.has('refresh')
        ? { requestId: randomUUID() }
        : undefined
      if (!getAgentSessionOptionLaunchCatalog(agent)?.supportsWorkerLaunchPreferences) {
        throw new RuntimeClientError(
          'capability_unsupported',
          `Agent ${agent} does not support --model at launch.`
        )
      }
      if (!isNativeChatAgent(agent)) {
        throw new RuntimeClientError(
          'capability_unsupported',
          `The host model catalog does not support discovery for ${agent}.`
        )
      }
      const { method, params, runtimeId } = await modelCatalogRequest(ctx, agent, refresh)
      const response = await readModelCatalogResponse(client, method, params, runtimeId, refresh)
      const result = listedCatalog(agent, response.result)
      // A refresh counts only when the host reports a listing completed after this request began.
      if (
        refresh &&
        (result.observation?.requestId !== refresh.requestId || !result.observation.refreshed)
      ) {
        throw new RuntimeClientError(
          'model_catalog_refresh_unproven',
          `${agent}: Orca did not confirm a fresh model listing. Try again.`,
          { agent, observation: result.observation ?? null }
        )
      }
      printResult({ ...response, result }, json, ({ models }) =>
        models.map(formatModelRow).join('\n')
      )
    } catch (error) {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update Orca on the connected host and the workspace host to list agent models.'
        )
      }
      throw error
    }
  }
}
