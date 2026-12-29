import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_TERMINAL_READ_MAX_LINES,
  pluginWorkspaceId
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import {
  bind,
  type BoundPluginHostMethod,
  type PluginHostMethodContext
} from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'
import { claimPluginReplacedActionRun } from '../../commands/plugin-command-replacement-deadline'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  pluginHostEffect as effect,
  pluginHostRenderer as renderer,
  pluginHostRpc as rpc,
  pluginWorkspaceSelector as workspaceSelector
} from './plugin-host-runtime-call'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { canonicalWorktreeIdentity } from '#shared/worktree/identity'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { listPluginProjects, listPluginWorkspaces } from './plugin-host-workspace-list'
import { recordPluginOpenedTerminal } from './plugin-opened-terminals'
import { pluginWorkspaceRuntimeHost } from './plugin-wsl-host-workspace-id'

const api = PLUGIN_HOST_API
const DEFAULT_READ_LINES = 200

// The parts of each runtime answer a host method reads; anything else is dropped.
const folderUpdateAnswer = lazyZodSchema(() =>
  z.object({
    folderWorkspace: z.object({ name: z.string() }).nullable()
  })
)
const worktreeSetAnswer = lazyZodSchema(() =>
  z.object({ worktree: z.object({ displayName: z.string() }) })
)
const worktreeShowAnswer = lazyZodSchema(() =>
  z.object({
    worktree: z.object({
      id: z.string(),
      repoId: z.string(),
      path: z.string(),
      hostId: z.string().default(LOCAL_EXECUTION_HOST_ID),
      instanceId: z.string().optional()
    })
  })
)
const terminalCreateAnswer = lazyZodSchema(() =>
  z.object({ terminal: z.object({ handle: z.string() }) })
)
const terminalReadAnswer = lazyZodSchema(() =>
  z.object({
    terminal: z.object({
      tail: z.array(z.string()),
      truncated: z.boolean().optional(),
      limited: z.boolean().optional()
    })
  })
)
const agentLaunchAnswer = lazyZodSchema(() =>
  z.object({
    outcome: z.object({ kind: z.literal('terminal'), handle: z.string() }),
    prompt: z.object({ outcome: z.string() }).optional()
  })
)

function failureDetail(error: unknown): string {
  if (error instanceof PluginHostCallError) {
    return error.detail ?? error.message
  }
  return errorMessage(error)
}

/** Null when unknown; the window then opens nothing on a WSL host. */
async function runningWslHosts({ wslHosts }: PluginHostServices) {
  return (await wslHosts?.list().catch(() => null)) ?? null
}

/** The id of a WSL host's workspace, also for one from before its project moved there; else null.
 *  `unlisted`: one this computer does not list, as on a paired computer, never moved from here. */
async function wslHostWorkspaceId(
  ctx: PluginHostMethodContext,
  workspaceId: string,
  unlisted = false
): Promise<string | null> {
  if (pluginWorkspaceRuntimeHost(workspaceId)) {
    return workspaceId
  }
  const { wslHosts } = ctx.services
  if (!wslHosts || parseWorkspaceKey(workspaceId)?.type === 'folder') {
    return null
  }
  // The desktop keeps a moved project's rows, so opening the old id would report success and show nothing.
  // A failed lookup refuses the open: it doesn't show that the project never moved.
  const answer = await rpc(ctx.services)('worktree.show', {
    worktree: workspaceSelector(workspaceId)
  }).catch((error: unknown) => {
    if (unlisted && failureDetail(error) === 'selector_not_found') {
      return null
    }
    throw error
  })
  if (answer === null) {
    return null
  }
  const { worktree } = worktreeShowAnswer.parse(answer)
  // Only this computer's projects move; an SSH host can have a project with the same id.
  if (worktree.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const { id, instanceId } = worktree
  const moved = await wslHosts.movedTo(worktree)
  if (!moved) {
    return null
  }
  if (!moved.environmentId || !instanceId) {
    throw new PluginHostCallError('action_failed', 'no workspace has this id')
  }
  return pluginWorkspaceId({
    id,
    identityKey: canonicalWorktreeIdentity({
      worktreeId: id,
      executionHostId: toRuntimeExecutionHostId(moved.environmentId),
      instanceId
    })
  })
}

export const PLUGIN_WORKSPACE_ACTION_HANDLERS = {
  'workspace.list': bind(api['workspace.list'], async (params, { services, scope }) =>
    listPluginWorkspaces(
      rpc(services),
      params?.includeStatus === true,
      services.runtimeRpc ?? services,
      { hosts: services.wslHosts, signal: scope.signal }
    )
  ),
  'project.list': bind(api['project.list'], async (_params, { services }) =>
    listPluginProjects(rpc(services))
  ),
  'workspace.open': bind(api['workspace.open'], async (params, ctx) => {
    const { workspaceId, sessionId, messageId } = params
    if (messageId !== undefined && sessionId === undefined) {
      throw new PluginHostCallError('invalid_params', 'messageId needs the sessionId of its chat')
    }
    if (sessionId !== undefined) {
      const chat = {
        workspaceId: (await wslHostWorkspaceId(ctx, workspaceId, true)) ?? workspaceId,
        sessionId,
        ...(messageId === undefined ? {} : { messageId })
      }
      const wslHosts = await runningWslHosts(ctx.services)
      ctx.scope.assertActive()
      const message = await renderer(ctx.services).openChat(chat, wslHosts)
      return { opened: true as const, ...(message ? { message } : {}) }
    }
    const hostWorkspaceId = await wslHostWorkspaceId(ctx, workspaceId)
    if (hostWorkspaceId) {
      // The runtime lists none of a WSL host's workspaces; Orca's window shows them.
      const wslHosts = await runningWslHosts(ctx.services)
      ctx.scope.assertActive()
      await renderer(ctx.services).openWslHostWorkspace(hostWorkspaceId, wslHosts)
      return { opened: true as const }
    }
    const scope = parseWorkspaceKey(workspaceId)
    if (scope?.type === 'folder') {
      // The runtime activates Git worktrees only; Orca's window shows a folder workspace.
      const wslHosts = await runningWslHosts(ctx.services)
      ctx.scope.assertActive()
      await renderer(ctx.services).openFolderWorkspace(scope.folderWorkspaceId, wslHosts)
      return { opened: true as const }
    }
    await effect(ctx, 'worktree.activate', { worktree: workspaceSelector(workspaceId) })
    return { opened: true as const }
  }),
  'workspace.rename': bind(api['workspace.rename'], async ({ workspaceId, name }, ctx) => {
    const trimmed = name.trim()
    const scope = parseWorkspaceKey(workspaceId)
    // The same update as a rename in the sidebar: the name is pinned and a pending
    // automatic (first agent message) rename is cancelled, so neither replaces it later.
    const renamed =
      scope?.type === 'folder'
        ? folderUpdateAnswer.parse(
            await effect(ctx, 'folderWorkspace.update', {
              folderWorkspaceId: scope.folderWorkspaceId,
              // Twins on two hosts can share a folder id; refuse rather than rename both.
              requireUniqueId: true,
              updates: {
                name: trimmed,
                pendingFirstAgentMessageRename: false,
                firstAgentMessageRenameError: null
              }
            })
          ).folderWorkspace?.name
        : worktreeSetAnswer.parse(
            await effect(ctx, 'worktree.set', {
              worktree: workspaceSelector(workspaceId),
              displayName: trimmed
            })
          ).worktree.displayName
    if (renamed === undefined) {
      throw new PluginHostCallError('action_failed', 'no workspace has this id')
    }
    // Orca keeps the old name while the workspace is moving to or from WSL.
    if (renamed !== trimmed) {
      throw new PluginHostCallError('conflict', 'the workspace cannot be renamed right now')
    }
    return { name: trimmed }
  }),
  'terminal.create': bind(api['terminal.create'], async (params, ctx) => {
    const answer = await effect(ctx, 'terminal.create', {
      worktree: workspaceSelector(params.workspaceId),
      ...(params.title ? { title: params.title } : {}),
      ...(params.command ? { command: params.command } : {}),
      // A mod works beside the person: the new terminal gets an inactive tab and never takes focus.
      presentation: 'background'
    })
    const terminalId = terminalCreateAnswer.parse(answer).terminal.handle
    // A plugin that lost approval, or a worker that cancelled, while the call ran gains no close
    // rights from it.
    ctx.scope.assertActive()
    if (!ctx.scope.signal?.aborted) {
      recordPluginOpenedTerminal(ctx.pluginId, terminalId)
    }
    return { terminalId }
  }),
  'terminal.read': bind(api['terminal.read'], async (params, { services, scope }) => {
    const limit = Math.min(params.maxLines ?? DEFAULT_READ_LINES, PLUGIN_TERMINAL_READ_MAX_LINES)
    const answer = await rpc(services)(
      'terminal.read',
      { terminal: params.terminalId, limit },
      scope.signal ? { signal: scope.signal } : {}
    )
    const { tail, truncated, limited } = terminalReadAnswer.parse(answer).terminal
    return {
      lines: tail.slice(-limit),
      // `limited`: the runtime itself kept only the newest lines.
      truncated: truncated === true || limited === true || tail.length > limit
    }
  }),
  'agent.launch': bind(api['agent.launch'], async (params, ctx) => {
    const prompt = params.prompt?.trim() ? params.prompt : undefined
    const published = Promise.withResolvers<unknown>()
    const launch = effect(
      ctx,
      'agent.launch',
      {
        target: { kind: 'existing', worktree: workspaceSelector(params.workspaceId) },
        agent: params.agent,
        // A terminal, so `terminal.read` and `terminal.sendText` reach the agent the call returns.
        surface: 'terminal',
        ...(prompt ? { prompt: { text: prompt, delivery: 'submit' } } : {}),
        presentation: 'background',
        launchSource: 'plugin'
      },
      published.resolve
    )
    // The prompt can outlive the host call while the agent's composer opens.
    const { handle: terminalId } = agentLaunchAnswer.parse(
      await Promise.race([published.promise, launch])
    ).outcome
    // A plugin that lost approval, or a worker that cancelled, while the call ran gains no close
    // rights from it.
    ctx.scope.assertActive()
    if (!ctx.scope.signal?.aborted) {
      recordPluginOpenedTerminal(ctx.pluginId, terminalId)
    }
    if (prompt) {
      const logUndelivered = (detail = '') =>
        ctx.scope.log?.(`agent.launch: the prompt did not reach ${terminalId}${detail}`)
      void launch.then(
        (answer) => {
          if (agentLaunchAnswer.safeParse(answer).data?.prompt?.outcome !== 'handed-to-terminal') {
            logUndelivered()
          }
        },
        (error: unknown) => logUndelivered(`: ${failureDetail(error)}`)
      )
    }
    return { terminalId }
  }),
  'editor.open': bind(api['editor.open'], async ({ workspaceId, path }, { services, scope }) => {
    const wslHosts = await runningWslHosts(services)
    scope.assertActive()
    await renderer(services).openFile(workspaceId, path, wslHosts)
    return { opened: true as const }
  }),
  'commands.run': bind(api['commands.run'], async ({ action }, { pluginId, services, scope }) => {
    scope.assertActive()
    claimPluginReplacedActionRun(pluginId, action)
    // Always Orca's own action, never a plugin command that replaces it: a replacement that
    // calls commands.run for the original would otherwise call itself.
    await renderer(services).runAction(action)
    return { ran: true as const }
  })
} satisfies Record<string, BoundPluginHostMethod>
