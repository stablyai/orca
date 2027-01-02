import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { PLUGIN_HOST_API } from '#shared/plugins/workers/plugin-host-api'
import { pluginWorkspaceId } from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import { WorktreeCreateSetupChoiceRefusedError } from '../../../runtime/workspaces/creation/worktree-create-setup-choice-refusal'
import {
  bind,
  type BoundPluginHostMethod,
  type PluginHostMethodContext
} from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'
import {
  pluginHostEffect as effect,
  pluginHostRpc as rpc,
  pluginRuntimeErrorIs,
  PluginRuntimeWorktreeCreatePartialError,
  type PluginRuntimeRpc
} from './plugin-host-runtime-call'
import { resolvePluginProject, type PluginProjectTarget } from './plugin-host-project-target'
import { recordPluginOpenedTerminal } from './plugin-opened-terminals'
import { PLUGIN_AGENT_RESUME_HANDLERS } from './plugin-host-agent-resume-binding'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { pluginWslHostIdentityKey } from '#shared/plugins/workers/plugin-wsl-host-identity-key'
import { isWslOrcadEnvironmentId } from '#shared/remote-runtime/wsl-hosts/wsl-host-environment-id'
import {
  PluginRuntimeMutationOutcomeUnknownError,
  pluginPairedRuntimeRpc,
  resolvePluginRuntimeProject,
  type PluginRuntimeProjectTarget
} from './plugin-host-runtime-project-create'
import {
  CREATED_WSL_WORKSPACE_LIST_TIMEOUT_MS,
  openPluginWslHostWorkspace
} from './plugin-host-workspace-method-bindings'

const api = PLUGIN_HOST_API

// The parts of each runtime answer these methods read; anything else is dropped.
const worktreeRecord = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    instanceId: z.string().optional(),
    identity: z.object({ key: z.string() }).optional()
  })
)
const worktreeCreateAnswer = lazyZodSchema(() => z.object({ worktree: worktreeRecord }))
const worktreeShowAnswer = lazyZodSchema(() => z.object({ worktree: worktreeRecord }))
const agentLaunchAnswer = lazyZodSchema(() =>
  z.object({
    worktreeId: z.string(),
    outcome: z.object({ handle: z.string() })
  })
)
const worktreeListAnswer = lazyZodSchema(() =>
  z.object({
    worktrees: z.array(
      worktreeRecord.extend({
        repoId: z.string(),
        path: z.string(),
        displayName: z.string().optional(),
        hostId: z.string().optional()
      })
    )
  })
)

const listedId = (worktree: z.output<typeof worktreeRecord>): string =>
  pluginWorkspaceId({ id: worktree.id, identityKey: worktree.identity?.key })

type WorkspaceCreateProject = PluginProjectTarget | PluginRuntimeProjectTarget

function projectListedId(
  project: WorkspaceCreateProject,
  worktree: z.output<typeof worktreeRecord>
): string {
  if (!('environmentId' in project)) {
    return listedId(worktree)
  }
  const identityKey = isWslOrcadEnvironmentId(project.environmentId)
    ? pluginWslHostIdentityKey(project.hostId, worktree)
    : undefined
  // Other paired computers are not in workspace.list, so retain their host-qualified locator.
  return identityKey
    ? pluginWorkspaceId({ id: worktree.id, identityKey })
    : composeWorktreeHostIdentity(project.hostId, worktree.id)
}

/** Every worktree of the project on its host; the list is not paged, so none is missed. */
async function projectWorktrees(call: PluginRuntimeRpc, project: WorkspaceCreateProject) {
  const { worktrees } = worktreeListAnswer.parse(
    await call('worktree.list', { limit: Number.MAX_SAFE_INTEGER })
  )
  return worktrees.filter(
    (worktree) =>
      worktree.repoId === project.id &&
      ('environmentId' in project || !project.hostId || worktree.hostId === project.hostId)
  )
}

const setupDecisionRequired = (): PluginHostCallError =>
  new PluginHostCallError(
    'action_failed',
    "this project's setup script needs a decision; pass setup: 'skip' or create it in Orca"
  )

export const PLUGIN_WORKSPACE_CREATE_HANDLERS = {
  'workspace.create': bind(api['workspace.create'], async (params, ctx) => {
    const runtimeHost = params.hostId ? parseExecutionHostId(params.hostId) : null
    if (params.hostId?.trim().startsWith('runtime:') && runtimeHost?.kind !== 'runtime') {
      throw new PluginHostCallError('invalid_params', 'hostId must be the value project.list gives')
    }
    const paired = runtimeHost?.kind === 'runtime' ? ctx.services.pairedRuntimes : null
    const call =
      runtimeHost?.kind === 'runtime' && paired
        ? pluginPairedRuntimeRpc(paired, runtimeHost.environmentId, ctx.scope)
        : rpc(ctx.services)
    const project =
      runtimeHost?.kind === 'runtime'
        ? await resolvePluginRuntimeProject(paired, call, params.projectId, params.hostId ?? '')
        : await resolvePluginProject(
            call,
            params.projectId,
            params.hostId,
            'pass the hostId project.list gives'
          )
    if (project.kind === 'folder') {
      throw new PluginHostCallError('action_failed', 'folder projects have no worktrees')
    }
    const existing = await projectWorktrees(call, project)
    const open = params.open === true
    // A creature no workspace of the project uses; a later clash gets a suffix from the host.
    const name =
      params.name?.trim() ||
      (
        await import('#shared/worktree/naming/worktree-name-suggestion')
      ).suggestCreatureNameForPaths(existing.map((w) => w.path))
    // Never `run`, an approved setup hash or a startup command: those approve or run repository
    // code the person has not. Absent, setup follows the project's settings and approvals.
    const create = {
      repo: `id:${project.id}`,
      ...(!('environmentId' in project) && project.hostId ? { repoHostId: project.hostId } : {}),
      name,
      ...(params.name
        ? { displayName: name, displayNameKind: 'user' }
        : { nameWasGenerated: true, displayNameKind: 'generated' }),
      ...(params.baseBranch ? { baseBranch: params.baseBranch } : {}),
      setupDecision: params.setup === 'skip' ? 'skip' : 'inherit',
      activate: open,
      // A plugin moves this window only: paired clients are not steered.
      ...(open ? { navigation: 'environmentId' in project ? 'caller' : 'host' } : {})
    }
    // Told apart by the class the runtime threw, never by its wording.
    const setupRefusal = (error: unknown): unknown =>
      pluginRuntimeErrorIs(error, WorktreeCreateSetupChoiceRefusedError)
        ? setupDecisionRequired()
        : error
    if (!params.agent) {
      const { worktree } = worktreeCreateAnswer.parse(
        await projectEffect(ctx, call, project, 'worktree.create', create).catch(
          async (error: unknown) => {
            const refusal = setupRefusal(error)
            throw refusal instanceof PluginRuntimeWorktreeCreatePartialError
              ? await withCreatedWorkspace(call, project, existing, name, error)
              : refusal
          }
        )
      )
      const workspaceId = projectListedId(project, worktree)
      await showCreatedWslWorkspace(ctx, project, workspaceId, open)
      return { workspaceId }
    }
    // The agent starts after setup, in the terminal setup ran in, as `orca worktree create
    // --agent` does; the prompt rides its launch.
    const launched = agentLaunchAnswer.parse(
      await projectEffect(ctx, call, project, 'agent.launch', {
        target: { kind: 'create-worktree', create },
        agent: params.agent,
        surface: 'terminal',
        presentation: open ? 'focused' : 'background',
        launchSource: 'plugin',
        ...(params.prompt ? { prompt: { text: params.prompt, delivery: 'submit' } } : {})
      }).catch(async (error: unknown) => {
        const refusal = setupRefusal(error)
        throw refusal === error
          ? await withCreatedWorkspace(call, project, existing, name, error)
          : refusal
      })
    )
    if ('environmentId' in project) {
      // A paired host's terminal handle is not a local terminal id. Returning it could let a
      // plugin address an unrelated local terminal with the same handle.
      if (isWslOrcadEnvironmentId(project.environmentId)) {
        let worktree: z.output<typeof worktreeRecord>
        try {
          ;({ worktree } = worktreeShowAnswer.parse(
            await call('worktree.show', { worktree: `id:${launched.worktreeId}` })
          ))
        } catch (error) {
          const locator = composeWorktreeHostIdentity(project.hostId, launched.worktreeId)
          throw new PluginHostCallError(
            'action_failed',
            `the agent was launched and the workspace was created: ${locator}; Orca could not confirm its canonical workspace id. Do not repeat the operation; ask the operator to inspect the selected host directly`,
            undefined,
            error instanceof Error ? error.message : undefined,
            { cause: error }
          )
        }
        const workspaceId = projectListedId(project, worktree)
        await showCreatedWslWorkspace(ctx, project, workspaceId, open)
        return { workspaceId }
      }
      return {
        workspaceId: composeWorktreeHostIdentity(project.hostId, launched.worktreeId)
      }
    }
    // The plugin may have lost approval while the agent started.
    ctx.scope.assertActive()
    recordPluginOpenedTerminal(ctx.pluginId, launched.outcome.handle)
    const { worktree } = worktreeShowAnswer.parse(
      await call('worktree.show', { worktree: `id:${launched.worktreeId}` })
    )
    return { workspaceId: listedId(worktree), terminalId: launched.outcome.handle }
  }),
  ...PLUGIN_AGENT_RESUME_HANDLERS
} satisfies Record<string, BoundPluginHostMethod>

/** WSL lives behind a paired runtime, but its workspace is displayed by this desktop window. */
async function showCreatedWslWorkspace(
  ctx: PluginHostMethodContext,
  project: WorkspaceCreateProject,
  workspaceId: string,
  open: boolean
): Promise<void> {
  if (!open || !('environmentId' in project) || !isWslOrcadEnvironmentId(project.environmentId)) {
    return
  }
  await openPluginWslHostWorkspace(ctx, workspaceId, CREATED_WSL_WORKSPACE_LIST_TIMEOUT_MS).catch(
    (error: unknown) => {
      const known = error instanceof PluginHostCallError
      const message = known
        ? error.message.replace(/\.\s*$/, '')
        : 'Orca could not show the workspace'
      throw new PluginHostCallError(
        known ? error.code : 'action_failed',
        `${message}; the workspace was created: ${workspaceId}`,
        known ? error.retryAfterMs : undefined,
        known ? error.detail : undefined,
        { cause: error }
      )
    }
  )
}

/** Whether a worktree is the one a create named `name` makes: it shows that name, or its folder
 *  is that name, or that name with the `-N` Orca adds when the name is taken. */
function madeFromName(
  worktree: { path: string; displayName?: string },
  name: string,
  pathBasename: (path: string) => string
): boolean {
  const folder = pathBasename(worktree.path)
  const suffix = folder.startsWith(`${name}-`) ? folder.slice(name.length + 1) : ''
  return (
    worktree.displayName === name ||
    folder === name ||
    (suffix.length > 0 && [...suffix].every((char) => char >= '0' && char <= '9'))
  )
}

/**
 * A launch can fail after its worktree exists; the refusal then names that workspace, so the
 * plugin can use or remove it. Found as the one new worktree of the project with this name.
 */
async function withCreatedWorkspace(
  call: PluginRuntimeRpc,
  project: WorkspaceCreateProject,
  before: readonly { id: string }[],
  name: string,
  error: unknown
): Promise<unknown> {
  if (error instanceof PluginRuntimeWorktreeCreatePartialError) {
    const locator =
      'environmentId' in project
        ? composeWorktreeHostIdentity(project.hostId, error.partial.worktreeId)
        : error.partial.worktreeId
    return new PluginHostCallError(
      error.code,
      `${error.message}; the selected host may contain a partial workspace or branch at ${locator}. Do not repeat the operation; ask the operator to inspect the selected host directly`,
      error.retryAfterMs,
      error.detail,
      { cause: error }
    )
  }
  // A lost reply cannot be reconstructed from a catalogue: WSL may have only disk state, and
  // another paired desktop does not list the worktree. Leave the operation non-repeatable and
  // let the operator inspect the selected host directly.
  if (error instanceof PluginRuntimeMutationOutcomeUnknownError) {
    return error
  }
  const known = new Set(before.map((worktree) => worktree.id))
  const { suggestionPathBasename } =
    await import('#shared/worktree/naming/worktree-name-suggestion')
  const created = await projectWorktrees(call, project).then(
    (after) =>
      after.filter(
        (worktree) =>
          !known.has(worktree.id) && madeFromName(worktree, name, suggestionPathBasename)
      ),
    () => []
  )
  if (created.length !== 1 || !(error instanceof PluginHostCallError)) {
    return error
  }
  return new PluginHostCallError(
    error.code,
    `${error.message}; the workspace was created: ${projectListedId(project, created[0])}`,
    error.retryAfterMs,
    error.detail,
    { cause: error }
  )
}

function projectEffect(
  ctx: PluginHostMethodContext,
  call: PluginRuntimeRpc,
  project: WorkspaceCreateProject,
  method: string,
  params: unknown
): Promise<unknown> {
  if (!('environmentId' in project)) {
    return effect(ctx, method, params)
  }
  ctx.scope.assertActive()
  return call(method, params, {
    ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {}),
    beforeEffect: () => ctx.scope.assertActive(),
    plugin: { key: ctx.pluginId, name: ctx.scope.pluginName ?? ctx.pluginId }
  })
}
