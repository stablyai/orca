// No method returns a value; only a person answers.
import {
  defineMethod,
  defineStreamingMethod,
  InvalidArgumentError,
  type RpcContext
} from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { namedOrCallerBot } from '../bots-caller-bot'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  SECRET_REQUEST_WAIT_DEFAULT_MS,
  SecretRequestCancelParams,
  SecretRequestCreateParams,
  SecretRequestRespondParams,
  SecretRequestsSubscribeParams,
  SecretRequestWaitParams,
  type SecretRequestCreateResult,
  type SecretRequestsFrame
} from '../../../../../shared/secret-requests/secret-request-contract'
import { isAllowedProjectSecretEnvName } from '../../../../credentials/project-secrets/project-runtime-secret-env'
import {
  SecretRequestRegistry,
  type SecretRequestTarget
} from '../../../../secret-requests/secret-request-registry'
import {
  createSecretRequestDelivery,
  sweepSecretRequestFiles
} from '../../../../secret-requests/secret-request-delivery'

const SECRET_REQUEST_TTL_MS = 30 * 60_000

let registry: SecretRequestRegistry | null = null
let subscriptionSeq = 0

function registryFor(runtime: RpcContext['runtime']): SecretRequestRegistry {
  if (registry) {
    return registry
  }
  sweepSecretRequestFiles()
  registry = new SecretRequestRegistry(
    createSecretRequestDelivery({
      listProjects: () => runtime.listProjects(),
      updateProject: (projectId, updates) => runtime.updateProject(projectId, updates),
      grantBotSecret: async (botId, projectId, name) => {
        await runtime.bots.update(botId, (bot) => {
          // Checked in the bot's queue: a bot moved since the request must not get the new project's NAME.
          if (bot.projectId !== projectId) {
            throw new Error(
              `${bot.name} moved to another project after asking. The value was kept in the project it asked from but not granted to it.`
            )
          }
          return bot.projectSecretGrants?.includes(name)
            ? null
            : { projectSecretGrants: [...(bot.projectSecretGrants ?? []), name] }
        })
      }
    })
  )
  return registry
}

function requirePerson(ctx: RpcContext): void {
  if (!isPersonCaller(ctx)) {
    throw Object.assign(
      new Error(
        'Only a person on this computer, its phone or a window paired to it answers a secret request.'
      ),
      { code: 'forbidden' }
    )
  }
}

const NO_PROJECT =
  'This workspace belongs to no project on this host. Name one with --project, or use --scope once.'

function projectOf(
  params: Pick<SecretRequestCreateParams, 'projectId' | 'worktreeId'>,
  ctx: RpcContext
): { projectId: string; keptIn: string } {
  const projects = ctx.runtime.listProjects()
  let projectId = params.projectId
  if (!projectId && params.worktreeId) {
    const repoId = getRepoIdFromWorktreeId(params.worktreeId)
    projectId = ctx.runtime
      .listVisibleProjectHostSetups()
      .find((setup) => setup.repoId === repoId)?.projectId
  }
  const project = projectId ? projects.find((entry) => entry.id === projectId) : undefined
  if (!project) {
    throw new InvalidArgumentError(params.projectId ? 'project_not_found' : NO_PROJECT)
  }
  return { projectId: project.id, keptIn: project.displayName }
}

function targetOf(params: SecretRequestCreateParams, ctx: RpcContext): SecretRequestTarget {
  if (params.scope === 'once') {
    return { scope: 'once' }
  }
  if (!isAllowedProjectSecretEnvName(params.name)) {
    throw new InvalidArgumentError(
      `${params.name} is reserved and can't be kept as a project secret. Use another name, or --scope once.`
    )
  }
  if (params.scope === 'project') {
    return { scope: 'project', ...projectOf(params, ctx) }
  }
  if (!params.callerSessionId) {
    throw new InvalidArgumentError("--scope bot runs from a bot's chat.")
  }
  const { bot } = namedOrCallerBot({ callerSessionId: params.callerSessionId }, ctx)
  if (!bot.projectId) {
    throw new InvalidArgumentError(
      `${bot.name} has no project to keep secrets in. Give it one in its settings, or use --scope once.`
    )
  }
  const { projectId } = projectOf({ projectId: bot.projectId }, ctx)
  return { scope: 'bot', botId: bot.id, projectId, keptIn: bot.name }
}

function friendly(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error)
  if (message === 'secret_request_not_found') {
    throw new InvalidArgumentError('No such secret request on this host.')
  }
  if (message === 'secret_request_closed') {
    throw new InvalidArgumentError('This secret request was already answered or has ended.')
  }
  throw error
}

export const SECRET_REQUEST_METHODS = [
  defineMethod({
    name: 'secretRequests.create',
    permission: 'workspace',
    share: 'not-shared',
    params: SecretRequestCreateParams,
    handler: (params, ctx): SecretRequestCreateResult =>
      registryFor(ctx.runtime).create({
        name: params.name,
        why: params.why,
        target: targetOf(params, ctx),
        ttlMs: params.timeoutMs ?? SECRET_REQUEST_TTL_MS
      })
  }),
  defineMethod({
    name: 'secretRequests.wait',
    permission: 'workspace',
    share: 'not-shared',
    params: SecretRequestWaitParams,
    handler: (params, ctx) =>
      registryFor(ctx.runtime)
        .wait(
          params.requestId,
          params.claim,
          params.timeoutMs ?? SECRET_REQUEST_WAIT_DEFAULT_MS,
          ctx.signal
        )
        .catch(friendly)
  }),
  defineMethod({
    name: 'secretRequests.cancel',
    permission: 'workspace',
    share: 'not-shared',
    params: SecretRequestCancelParams,
    handler: (params, ctx) => {
      try {
        registryFor(ctx.runtime).cancel(params.requestId, params.claim)
      } catch (error) {
        friendly(error)
      }
      return { cancelled: true }
    }
  }),
  defineMethod({
    name: 'secretRequests.respond',
    permission: 'workspace',
    share: 'not-shared',
    params: SecretRequestRespondParams,
    handler: async (params, ctx) => {
      requirePerson(ctx)
      const state = await registryFor(ctx.runtime)
        .respond(
          params.requestId,
          params.decision === 'provide'
            ? { decision: 'provide', value: params.value }
            : { decision: 'decline' }
        )
        .catch(friendly)
      return { state }
    }
  }),
  defineStreamingMethod({
    name: 'secretRequests.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: SecretRequestsSubscribeParams,
    handler: async (_params, ctx, emit) => {
      requirePerson(ctx)
      const { runtime, connectionId, signal } = ctx
      await new Promise<void>((resolve) => {
        const send = (frame: SecretRequestsFrame): void => emit(frame)
        const stop = registryFor(runtime).subscribe((requests) =>
          send({ type: 'snapshot', requests })
        )
        let ended = false
        const end = (): void => {
          if (!ended) {
            ended = true
            stop()
            send({ type: 'end' })
            resolve()
          }
        }
        signal?.addEventListener('abort', end, { once: true })
        runtime.registerSubscriptionCleanup(
          `secret-requests-${connectionId ?? 'inproc'}-${++subscriptionSeq}`,
          end,
          connectionId
        )
      })
    }
  })
]
