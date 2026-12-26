// Executes Antigravity orchestration MCP tool calls via in-process RPC with strict session and dispatch fencing.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { errorMessage } from '#shared/errors/error-message'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcDispatcher } from '../../rpc/dispatcher'
import type { RpcRequest } from '../../rpc/core'
import { canonicalOrcaSessionId } from '../addressing/session-lineage/canonical-orca-session-id'
import { resolveOrcaSessionParty } from '../addressing/orchestration-party'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow } from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import {
  ALLOWED_BOT_SEND_TYPES,
  ANTIGRAVITY_BOT_MCP_TOOLS,
  ANTIGRAVITY_WORKER_MCP_TOOLS,
  FORBIDDEN_BOT_REPLY_KEYS,
  FORBIDDEN_BOT_SEND_KEYS,
  isValidBotSendRecipient,
  type AntigravityOrchestrationMcpRole
} from './antigravity-orchestration-mcp-contract'

export type AntigravityMcpToolOutcome = {
  isError: boolean
  payload: unknown
}

type ToolCallContext = {
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>
  dispatcher: Pick<RpcDispatcher, 'dispatch'>
  sessionId: string
  role: AntigravityOrchestrationMcpRole
  isGrantActive?: () => boolean
  nextRequestId: () => string
}

const WORKER_ALLOWED_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  orca_worker_ask: new Set(['dispatchId', 'question', 'resume', 'options', 'wait', 'timeoutMs']),
  orca_worker_escalate: new Set([
    'dispatchId',
    'taskId',
    'subject',
    'body',
    'threadId',
    'priority',
    'retryRequest'
  ]),
  orca_worker_done: new Set([
    'dispatchId',
    'taskId',
    'subject',
    'body',
    'outcome',
    'filesModified',
    'reportPath',
    'retryRequest'
  ]),
  orca_worker_progress: new Set(['dispatchId', 'note', 'retryRequest']),
  orca_worker_reply: new Set(['id', 'body', 'retryRequest']),
  orca_worker_check: new Set(['dispatchId', 'unread', 'peek', 'types']),
  orca_worker_brief: new Set(['dispatchId'])
}

const BOT_ALLOWED_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  orca_bot_send_message: new Set([
    'to',
    'subject',
    'body',
    'type',
    'item',
    'chat',
    'threadId',
    'priority',
    'retryRequest'
  ]),
  orca_bot_reply_message: new Set(['id', 'body', 'retryRequest']),
  orca_bot_check_messages: new Set(['unread', 'peek', 'types'])
}

function rejectUnknownKeys(
  args: Record<string, unknown>,
  allowed: ReadonlySet<string> | undefined,
  forbidden: readonly string[] = []
): void {
  for (const key of forbidden) {
    if (key in args && args[key] !== undefined) {
      throw new OrchestrationError('invalid_argument', `Field ${key} is not allowed.`)
    }
  }
  if (!allowed) {
    return
  }
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      throw new OrchestrationError('invalid_argument', `Unknown field ${key}.`)
    }
  }
}

function readRequiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new OrchestrationError('invalid_argument', `Missing or empty ${key}.`)
  }
  return value
}

function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    throw new OrchestrationError('invalid_argument', `${key} must be a string.`)
  }
  return value
}

function readOptionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key]
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'boolean') {
    throw new OrchestrationError('invalid_argument', `${key} must be a boolean.`)
  }
  return value
}

function readOptionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key]
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new OrchestrationError('invalid_argument', `${key} must be an array of strings.`)
  }
  return value
}

function readOptionalPriority(
  args: Record<string, unknown>
): 'normal' | 'high' | 'urgent' | undefined {
  const value = readOptionalString(args, 'priority')
  if (value === undefined) {
    return undefined
  }
  if (value !== 'normal' && value !== 'high' && value !== 'urgent') {
    throw new OrchestrationError('invalid_argument', 'Invalid priority.')
  }
  return value
}

function readOptionalItem(args: Record<string, unknown>): string | undefined {
  const value = args.item
  if (value === undefined) {
    return undefined
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value)
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim()
  }
  throw new OrchestrationError('invalid_argument', 'item must be a positive item number.')
}

function sessionAddress(sessionId: string): string {
  if (!isOrcaSessionId(sessionId)) {
    throw new OrchestrationError('invalid_argument', 'Invalid Orca session ID.')
  }
  return formatOrcaSessionAddress(sessionId)
}

function assertAssignedDispatch(
  db: OrchestrationDb,
  sessionId: string,
  dispatchId: string,
  options: { allowSettled: boolean }
): DispatchContextRow {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch) {
    throw new OrchestrationError(
      'forbidden',
      `Dispatch ${dispatchId} does not belong to this worker session.`
    )
  }
  const canonical: OrcaSessionId | string = isOrcaSessionId(sessionId)
    ? canonicalOrcaSessionId(sessionId)
    : sessionId
  let owned = dispatch.assignee_orca_session_id === canonical
  if (!owned && isOrcaSessionId(canonical)) {
    try {
      owned = resolveOrcaSessionParty(canonical, db).address === dispatch.assignee_handle
    } catch {
      owned = false
    }
  }
  if (!owned) {
    throw new OrchestrationError(
      'forbidden',
      `Dispatch ${dispatchId} does not belong to this worker session.`
    )
  }
  if (!options.allowSettled && dispatch.status !== 'pending' && dispatch.status !== 'dispatched') {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${dispatchId} is no longer active (${dispatch.status}).`
    )
  }
  return dispatch
}

async function callOrchestrationRpc(
  ctx: ToolCallContext,
  method: string,
  params: Record<string, unknown>,
  retryRequest?: string
): Promise<AntigravityMcpToolOutcome> {
  const request: RpcRequest = {
    id: ctx.nextRequestId(),
    authToken: '',
    method,
    params,
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
    ...(retryRequest ? { orchestrationRequestId: retryRequest } : {}),
    orchestrationCompatibilityEvidence: { agentSessionId: ctx.sessionId }
  }
  if (ctx.isGrantActive && !ctx.isGrantActive()) {
    throw new OrchestrationError('forbidden', 'Orca MCP grant has been revoked.')
  }
  const response = await ctx.dispatcher.dispatch(request)
  if (!response.ok) {
    return { isError: true, payload: { error: response.error } }
  }
  const rejected =
    isPlainRecord(response.result) &&
    isPlainRecord(response.result.lifecycle) &&
    response.result.lifecycle.action === 'rejected'
  return { isError: rejected, payload: response.result }
}

async function runWorkerTool(
  ctx: ToolCallContext,
  name: string,
  args: Record<string, unknown>
): Promise<AntigravityMcpToolOutcome> {
  rejectUnknownKeys(args, WORKER_ALLOWED_KEYS[name])
  const db = ctx.runtime.getOrchestrationDb()
  const from = sessionAddress(ctx.sessionId)
  const retryRequest = readOptionalString(args, 'retryRequest')

  if (name === 'orca_worker_done' || name === 'orca_worker_escalate') {
    const dispatchId = readRequiredString(args, 'dispatchId')
    const taskId = readRequiredString(args, 'taskId')
    const dispatch = assertAssignedDispatch(db, ctx.sessionId, dispatchId, {
      allowSettled: name === 'orca_worker_done'
    })
    if (dispatch.task_id !== taskId) {
      throw new OrchestrationError(
        'task_dispatch_mismatch',
        `Task ${taskId} does not belong to Dispatch ${dispatchId}.`
      )
    }
    const subject = readRequiredString(args, 'subject')
    const body = readRequiredString(args, 'body')
    if (name === 'orca_worker_done') {
      const outcome = readRequiredString(args, 'outcome')
      if (outcome !== 'succeeded' && outcome !== 'failed') {
        throw new OrchestrationError('invalid_argument', 'Invalid outcome.')
      }
      const filesModified = readOptionalStringArray(args, 'filesModified')
      const reportPath = readOptionalString(args, 'reportPath')
      const payload = {
        taskId,
        dispatchId,
        outcome,
        ...(filesModified?.length ? { filesModified } : {}),
        ...(reportPath ? { reportPath } : {})
      }
      return callOrchestrationRpc(
        ctx,
        'orchestration.send',
        {
          from,
          type: 'worker_done',
          subject,
          body,
          waitForLifecycleSettlement: true,
          payload: JSON.stringify(payload)
        },
        retryRequest
      )
    }
    return callOrchestrationRpc(
      ctx,
      'orchestration.send',
      {
        from,
        type: 'escalation',
        subject,
        body,
        threadId: readOptionalString(args, 'threadId'),
        priority: readOptionalPriority(args),
        payload: JSON.stringify({ taskId, dispatchId })
      },
      retryRequest
    )
  }

  if (name === 'orca_worker_ask') {
    const dispatchId = readRequiredString(args, 'dispatchId')
    assertAssignedDispatch(db, ctx.sessionId, dispatchId, { allowSettled: true })
    const question = readOptionalString(args, 'question')
    const resume = readOptionalString(args, 'resume')
    const options = readOptionalStringArray(args, 'options')
    const hasQuestion = question !== undefined && question.trim().length > 0
    if ((hasQuestion ? 1 : 0) + (resume ? 1 : 0) !== 1) {
      throw new OrchestrationError('invalid_argument', 'Provide exactly one of question or resume.')
    }
    if (resume && options !== undefined) {
      throw new OrchestrationError('invalid_argument', 'options is only valid with question.')
    }
    const wait = readOptionalBoolean(args, 'wait') ?? Boolean(resume)
    const timeoutMs = args.timeoutMs
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs))) {
      throw new OrchestrationError('invalid_argument', 'timeoutMs must be a finite number.')
    }
    return callOrchestrationRpc(ctx, 'orchestration.ask', {
      from,
      dispatch: dispatchId,
      question: hasQuestion ? question : undefined,
      resume,
      options: options?.join(','),
      wait: wait ? undefined : false,
      timeoutMs
    })
  }

  if (name === 'orca_worker_progress') {
    const dispatchId = readRequiredString(args, 'dispatchId')
    const dispatch = assertAssignedDispatch(db, ctx.sessionId, dispatchId, { allowSettled: false })
    return callOrchestrationRpc(
      ctx,
      'orchestration.taskUpdate',
      {
        id: dispatch.task_id,
        dispatch: dispatchId,
        note: readRequiredString(args, 'note'),
        callerTerminalHandle: from
      },
      retryRequest
    )
  }

  if (name === 'orca_worker_reply') {
    return callOrchestrationRpc(
      ctx,
      'orchestration.reply',
      { id: readRequiredString(args, 'id'), body: readRequiredString(args, 'body'), from },
      retryRequest
    )
  }

  if (name === 'orca_worker_check') {
    const dispatchId = readOptionalString(args, 'dispatchId')
    if (dispatchId !== undefined) {
      assertAssignedDispatch(db, ctx.sessionId, dispatchId, { allowSettled: true })
    }
    return callOrchestrationRpc(ctx, 'orchestration.check', {
      terminal: from,
      dispatch: dispatchId,
      unread: readOptionalBoolean(args, 'unread'),
      peek: readOptionalBoolean(args, 'peek'),
      types: readOptionalString(args, 'types')
    })
  }

  const dispatchId = readRequiredString(args, 'dispatchId')
  assertAssignedDispatch(db, ctx.sessionId, dispatchId, { allowSettled: true })
  return callOrchestrationRpc(ctx, 'orchestration.brief', { dispatch: dispatchId })
}

async function runBotTool(
  ctx: ToolCallContext,
  name: string,
  args: Record<string, unknown>
): Promise<AntigravityMcpToolOutcome> {
  const from = sessionAddress(ctx.sessionId)
  const retryRequest = readOptionalString(args, 'retryRequest')
  if (name === 'orca_bot_send_message') {
    rejectUnknownKeys(args, BOT_ALLOWED_KEYS[name], FORBIDDEN_BOT_SEND_KEYS)
    const to = readRequiredString(args, 'to')
    if (!isValidBotSendRecipient(to)) {
      throw new OrchestrationError(
        'invalid_argument',
        'Recipient must be a local bot:<name>, orca_session_id:<uuid>, or dispatch:<id>.'
      )
    }
    const type = readOptionalString(args, 'type') ?? 'status'
    if (!ALLOWED_BOT_SEND_TYPES.has(type)) {
      throw new OrchestrationError(
        'invalid_argument',
        `Message type ${type} is not allowed on orca_bot_send_message.`
      )
    }
    return callOrchestrationRpc(
      ctx,
      'orchestration.send',
      {
        from,
        to,
        type,
        subject: readRequiredString(args, 'subject'),
        body: readRequiredString(args, 'body'),
        item: readOptionalItem(args),
        chat: readOptionalString(args, 'chat'),
        threadId: readOptionalString(args, 'threadId'),
        priority: readOptionalPriority(args)
      },
      retryRequest
    )
  }

  if (name === 'orca_bot_reply_message') {
    rejectUnknownKeys(args, BOT_ALLOWED_KEYS[name], FORBIDDEN_BOT_REPLY_KEYS)
    return callOrchestrationRpc(
      ctx,
      'orchestration.reply',
      { id: readRequiredString(args, 'id'), body: readRequiredString(args, 'body'), from },
      retryRequest
    )
  }

  rejectUnknownKeys(args, BOT_ALLOWED_KEYS[name])
  return callOrchestrationRpc(ctx, 'orchestration.check', {
    terminal: from,
    unread: readOptionalBoolean(args, 'unread'),
    peek: readOptionalBoolean(args, 'peek'),
    types: readOptionalString(args, 'types')
  })
}

export async function executeAntigravityOrchestrationMcpTool(
  ctx: ToolCallContext,
  toolName: string,
  rawArgs: unknown
): Promise<AntigravityMcpToolOutcome> {
  try {
    if (ctx.isGrantActive && !ctx.isGrantActive()) {
      throw new OrchestrationError('forbidden', 'Orca MCP grant has been revoked.')
    }
    const args = rawArgs === undefined ? {} : isPlainRecord(rawArgs) ? rawArgs : null
    if (!args) {
      throw new OrchestrationError('invalid_argument', 'Tool arguments must be an object.')
    }
    if (ctx.role === 'worker') {
      if (!ANTIGRAVITY_WORKER_MCP_TOOLS.has(toolName)) {
        throw new OrchestrationError('forbidden', `Tool ${toolName} is not allowed for workers.`)
      }
      return await runWorkerTool(ctx, toolName, args)
    }
    if (!ANTIGRAVITY_BOT_MCP_TOOLS.has(toolName)) {
      throw new OrchestrationError('forbidden', `Tool ${toolName} is not allowed for bot chats.`)
    }
    return await runBotTool(ctx, toolName, args)
  } catch (error) {
    const code = error instanceof OrchestrationError ? error.code : 'internal_error'
    const message = errorMessage(error)
    return { isError: true, payload: { error: { code, message } } }
  }
}
