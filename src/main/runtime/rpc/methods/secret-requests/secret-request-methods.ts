// No method returns a value; only a person answers.
import {
  defineMethod,
  defineStreamingMethod,
  InvalidArgumentError,
  type RpcContext
} from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { namedOrCallerBot } from '../bots/access/caller-bot'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import {
  isNativeLocalLocation,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { readStructuredAgentSessionRecord } from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  SECRET_REQUEST_WAIT_DEFAULT_MS,
  SECRET_VERIFY_TRIES,
  SecretRequestCancelParams,
  SecretRequestCreateParams,
  SecretRequestRespondParams,
  SecretRequestsSubscribeParams,
  SecretRequestsUnsubscribeParams,
  SecretRequestWaitParams,
  type SecretRequestCreateResult,
  type SecretRequestsFrame
} from '#shared/secret-requests/secret-request-contract'
import { isAllowedProjectSecretEnvName } from '../../../../credentials/project-secrets/project-runtime-secret-env'
import { requireEncryptedSecretStore } from '../../../../credentials/project-secrets/project-secret-sealing'
import {
  SECRET_REQUESTS_OPEN_PER_REQUESTER,
  SecretRequestRegistry,
  type SecretRequestTarget
} from '../../../../secret-requests/secret-request-registry'
import { createSecretRequestDelivery } from '../../../../secret-requests/secret-request-delivery'
import { rememberKnownSecret } from '#shared/observability/known-secret-redaction'
import { createSecretVerifyStore } from '../../../../secret-requests/secret-verify-store'
import { errorMessage } from '#shared/errors/error-message'

const SECRET_REQUEST_TTL_MS = 30 * 60_000

let registry: SecretRequestRegistry | null = null
const verifyStore = createSecretVerifyStore()

function notSet(name: string): InvalidArgumentError {
  return new InvalidArgumentError(
    `No value is set for ${name} on this host. Set one first with \`orca secret set --name ${name}\`; its owner types it on a card.`
  )
}
let subscriptionSeq = 0

function registryFor(runtime: RpcContext['runtime']): SecretRequestRegistry {
  if (registry) {
    return registry
  }
  registry = new SecretRequestRegistry(
    createSecretRequestDelivery({
      listProjects: () => runtime.listProjects(),
      updateProject: (projectId, updates) => runtime.updateProject(projectId, updates)
    }),
    {
      matches: async (name, answer) => {
        const matched = await verifyStore.matches(name, answer)
        if (matched === null) {
          throw notSet(name)
        }
        // Only a match is the host's sealed value; a wrong answer is never kept, even for redaction.
        if (matched) {
          rememberKnownSecret(name, answer)
        }
        return matched
      },
      seal: async (name, value) => {
        rememberKnownSecret(name, value)
        await verifyStore.set(name, value)
      }
    }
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

/** The workspace of the chat the host verified the call came from, else the one the caller names:
 *  a native chat gets no ORCA_WORKTREE_ID, and a named project needs no workspace. */
function callerWorktreeId(
  params: Pick<SecretRequestCreateParams, 'projectId' | 'worktreeId'>,
  ctx: RpcContext
): string | undefined {
  if (params.projectId || ctx.pairedDeviceId !== undefined) {
    return params.worktreeId
  }
  const sessionId = sessionCallerOf(ctx.orchestrationCaller)?.sessionId
  const location = sessionId ? readStructuredAgentSessionRecord(sessionId)?.location : undefined
  return location && isNativeLocalLocation(location) && location.workspaceKind === 'git-worktree'
    ? location.workspaceId
    : params.worktreeId
}

function projectOf(
  params: Pick<SecretRequestCreateParams, 'projectId' | 'worktreeId'>,
  ctx: RpcContext
): { projectId: string; keptIn: string } {
  const projects = ctx.runtime.listProjects()
  let projectId = params.projectId
  if (!projectId && params.worktreeId) {
    const repoId = getRepoIdFromWorktreeId(params.worktreeId)
    const owners = new Set(
      ctx.runtime
        .listVisibleProjectHostSetups()
        .filter((setup) => setup.repoId === repoId)
        .map((setup) => setup.projectId)
    )
    // A guess could replace another project's secret.
    if (owners.size > 1) {
      throw new InvalidArgumentError(
        'This workspace belongs to more than one project. Name one with --project.'
      )
    }
    projectId = owners.values().next().value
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
  // Every other scope seals on this host, so a missing keyring refuses before the card opens.
  try {
    requireEncryptedSecretStore()
  } catch (error) {
    const reason = errorMessage(error)
    throw new InvalidArgumentError(
      `${reason.replace(/\.$/, '')}. Use --scope once to hand it over without keeping it.`
    )
  }
  if (params.scope === 'verify' || params.scope === 'set') {
    return { scope: params.scope }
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
  return { scope: 'bot', ...projectOf({ projectId: bot.projectId }, ctx) }
}

/** Who asks, by the caller's own ids: a paired client's session id names nothing on this host. */
function requesterOf(
  params: SecretRequestCreateParams,
  ctx: RpcContext
): { requester: string; askedFrom?: string } {
  const sessionId = ctx.pairedDeviceId === undefined ? params.callerSessionId : undefined
  const bot =
    sessionId && ctx.runtime.parts.bots.records.enabled()
      ? botOfSession(ctx.runtime.parts.bots.records, sessionId)
      : null
  const place = params.worktreeId
    ? ctx.runtime.parts.sessions.getWorkspaceLabel(params.worktreeId, LOCAL_EXECUTION_HOST_ID)
    : null
  const askedFrom =
    bot?.name ?? (place ? [place.repo, place.workspace].filter(Boolean).join(' / ') : undefined)
  return {
    requester: JSON.stringify([
      ctx.pairedDeviceId ?? null,
      params.worktreeId ?? null,
      sessionId ?? null
    ]),
    ...(askedFrom ? { askedFrom } : {})
  }
}

function friendly(error: unknown): never {
  const message = errorMessage(error)
  if (message === 'secret_request_not_found') {
    throw new InvalidArgumentError('No such secret request on this host.')
  }
  if (message === 'secret_request_closed') {
    throw new InvalidArgumentError('This secret request was already answered or has ended.')
  }
  if (message === 'secret_request_too_many') {
    throw new InvalidArgumentError(
      `This agent already has ${SECRET_REQUESTS_OPEN_PER_REQUESTER} secret requests open. Wait for one to end, or withdraw one, before asking again.`
    )
  }
  if (message === 'secret_verify_open') {
    throw new InvalidArgumentError('A verify request for this name is already open on this host.')
  }
  if (message === 'secret_verify_busy') {
    throw new InvalidArgumentError('Another answer to this request is being checked. Try again.')
  }
  if (message === 'secret_verify_rate_limited') {
    throw new InvalidArgumentError(
      'Too many wrong answers for this name lately. Try again in 15 minutes.'
    )
  }
  throw error
}

export const SECRET_REQUEST_METHODS = [
  defineMethod({
    name: 'secretRequests.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SecretRequestCreateParams,
    handler: async (asked, ctx): Promise<SecretRequestCreateResult> => {
      const params = { ...asked, worktreeId: callerWorktreeId(asked, ctx) }
      const target = targetOf(params, ctx)
      if (target.scope === 'verify' && !(await verifyStore.has(params.name))) {
        throw notSet(params.name)
      }
      try {
        return registryFor(ctx.runtime).create({
          name: params.name,
          why: params.why,
          target,
          ttlMs: params.timeoutMs ?? SECRET_REQUEST_TTL_MS,
          ...requesterOf(params, ctx)
        })
      } catch (error) {
        friendly(error)
      }
    }
  }),
  defineMethod({
    name: 'secretRequests.wait',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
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
    callers: { phone: 'refused', teammate: 'refused' },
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
    // The request waits on the host whose agent asked; the phone answers it there.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: SecretRequestRespondParams,
    handler: async (params, ctx) => {
      requirePerson(ctx)
      const registry = registryFor(ctx.runtime)
      const state = await registry
        .respond(
          params.requestId,
          params.decision === 'provide'
            ? { decision: 'provide', value: params.value }
            : { decision: 'decline' }
        )
        .catch(friendly)
      if (state === 'retry') {
        // An error, so any phone or window, however old, keeps the card open and says why.
        const left = registry.list().find((card) => card.id === params.requestId)?.verify?.triesLeft
        throw new InvalidArgumentError(
          `That didn't match. Try again (${left ?? 0} of ${SECRET_VERIFY_TRIES} left).`
        )
      }
      return { state }
    }
  }),
  defineStreamingMethod({
    name: 'secretRequests.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: SecretRequestsSubscribeParams,
    handler: async (_params, ctx, emit) => {
      requirePerson(ctx)
      const { runtime, connectionId, requestId, signal } = ctx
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
        // A connection that closed while the dispatcher loaded this handler already aborted.
        if (signal?.aborted) {
          end()
          return
        }
        runtime.parts.events.subscriptions.register(
          `secret-requests-${connectionId ?? 'inproc'}-${++subscriptionSeq}`,
          end,
          connectionId,
          // A phone ends this one stream by its request id (`secretRequests.unsubscribe`).
          requestId
        )
      })
    }
  }),
  defineMethod({
    name: 'secretRequests.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: SecretRequestsUnsubscribeParams,
    handler: ({ subscriptionId }, { runtime, connectionId }) => {
      runtime.parts.events.subscriptions.releaseByRequest(connectionId, subscriptionId)
      return { unsubscribed: true }
    }
  })
]
