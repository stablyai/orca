import { z } from 'zod'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import type { AcpExtensionRequest } from '../acp/protocol/acp-session-runtime-options'
import type { SessionUpdate } from '../acp/generated/acp-protocol.generated'
import type { AcpAgentError } from '../acp/transport/acp-errors'
import { ACP_SILENT_TURN_METHOD } from '../acp/timeline/acp-silent-turn'
import {
  GAJAE_CODE_MODEL_VALUES,
  gajaeCodeListedSelection,
  gajaeCodeSignedOut,
  listGajaeCodeModels
} from './gajae-code-models'
import { readGajaeCodeSessionHost } from './gajae-code-session-host'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const errorDataSchema = lazyZodSchema(() => z.looseObject({ code: z.string() }))
const refusalSchema = lazyZodSchema(() => z.looseObject({ ok: z.literal(false) }))
const goalSchema = lazyZodSchema(() =>
  z.looseObject({
    page: z.looseObject({
      items: z.array(z.looseObject({ goal: z.looseObject({ status: z.string() }).nullish() }))
    })
  })
)
const jobsSchema = lazyZodSchema(() =>
  z.looseObject({
    page: z.looseObject({
      items: z.array(
        z.looseObject({
          running: z.array(z.unknown()),
          delivery: z.looseObject({
            queued: z.number(),
            delivering: z.boolean(),
            pendingJobIds: z.array(z.unknown())
          })
        })
      )
    })
  })
)
const contextSchema = lazyZodSchema(() =>
  z.looseObject({
    page: z.looseObject({ items: z.array(z.looseObject({ isStreaming: z.boolean() })) })
  })
)
const evalInputSchema = lazyZodSchema(() =>
  z.looseObject({ cells: z.array(z.looseObject({ code: z.string() })) })
)
// Only fields a person need not see to approve it; any other shows the whole input.
const commandInputSchema = lazyZodSchema(() =>
  z.strictObject({ command: z.string(), timeout: z.number().optional() })
)
const phaseSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionUpdate: z.literal('session_info_update'),
    updatedAt: z.string().nullish(),
    _meta: z.looseObject({ gjcPhase: z.string() })
  })
)

function errorCode(error: AcpAgentError): string | undefined {
  return errorDataSchema.safeParse(error.data).data?.code
}

const query = (request: AcpExtensionRequest, sessionId: string, name: string): Promise<unknown> =>
  request('_gjc/sdk/query', { sessionId, query: name })

const operateGoal = (request: AcpExtensionRequest, sessionId: string, op: 'pause' | 'resume') =>
  request('_gjc/sdk/control', { sessionId, operation: 'mode.goal.operate', input: { op } })

async function isStreaming(request: AcpExtensionRequest, sessionId: string): Promise<boolean> {
  const context = contextSchema.parse(await query(request, sessionId, 'context.get'))
  return context.page.items[0]?.isStreaming === true
}

/** An active goal starts its next turn as each one ends. */
async function goalActive(request: AcpExtensionRequest, sessionId: string): Promise<boolean> {
  const goals = goalSchema.safeParse(await query(request, sessionId, 'goal.list/get')).data
  return goals?.page.items[0]?.goal?.status === 'active'
}

function gajaeCodePhase(
  update: SessionUpdate | undefined
): 'working' | 'idle' | 'ended' | undefined {
  const info = phaseSchema.safeParse(update).data
  if (!info) {
    return undefined
  }
  if (info._meta.gjcPhase !== 'idle') {
    return 'working'
  }
  // GJC also says idle while it opens and after a refused prompt; only a real end is dated.
  return info.updatedAt ? 'ended' : 'idle'
}

export const GAJAE_CODE_ACP_DIALECT: AcpDialect = {
  clientCapabilities: { elicitation: { form: {} } },
  // Without it, GJC_ACP_PERMISSION_MODE runs tools unasked.
  askCapabilities: { _meta: { gjc: { permissionHandling: 'prompt' } } },
  // A session without a permission channel then refuses its tools until a restart pins the ask.
  askFromNow: async (request, sessionId) => {
    const answer = await request('_gjc/sdk/control', {
      sessionId,
      operation: 'permission_mode.set',
      input: { mode: 'prompt' }
    })
    if (refusalSchema.safeParse(answer).success) {
      throw new Error('GJC refused to change its permission mode')
    }
  },
  // `session/cancel` is refused for a turn GJC started itself.
  pauseOwnWork: async (request, sessionId) => {
    if (await goalActive(request, sessionId)) {
      await operateGoal(request, sessionId, 'pause')
    }
  },
  // `/clear` empties the session behind the chat's transcript.
  withheldCommands: ['clear'],
  skillDescription: ({ name, description }) => (name.startsWith('skill:') ? description : null),
  authenticationRequired: (error) => error.code === -32000,
  // Session hosts belong to GJC's broker, not to the ACP process Orca ends.
  closesSession: true,
  // Goals and finished subagents start work with no prompt.
  reactiveWakeups: true,
  agentPhase: gajaeCodePhase,
  // GJC names no tool, and a command's title repeats the command its row already shows.
  toolName: ({ title }) => /^(bash|shell|exec): /.exec(title ?? '')?.[1],
  // A title is `Eval js` or an 80-character preview, never all that would run.
  permissionInput: ({ rawInput }) => {
    const cells = evalInputSchema.safeParse(rawInput).data?.cells
    if (cells) {
      return cells.map((cell) => cell.code).join('\n\n')
    }
    return commandInputSchema.safeParse(rawInput).data?.command ?? rawInput
  },
  // A goal's first continuation is already streaming when GJC dates its idle.
  silentTurnRunning: isStreaming,
  notification: (method) =>
    method === ACP_SILENT_TURN_METHOD ? { disposition: 'map', started: true } : undefined,
  promptBusy: (error) => error.code === -32603 && errorCode(error) === 'busy',
  // The refusal takes seconds and follows the echo; a dated working phase follows a taken prompt.
  promptTaken: (update) => gajaeCodePhase(update) === 'working',
  // A waiting message would never find GJC idle under a running goal. A goal left idle, as by a
  // question card's Cancel, stays so: resuming it would start it again after the message.
  makeRoomForPrompt: async (request, sessionId) => {
    if (!(await goalActive(request, sessionId)) || !(await isStreaming(request, sessionId))) {
      return undefined
    }
    await operateGoal(request, sessionId, 'pause')
    return {
      idle: async () => !(await isStreaming(request, sessionId)),
      resume: () => operateGoal(request, sessionId, 'resume')
    }
  },
  modelValues: GAJAE_CODE_MODEL_VALUES,
  listModels: listGajaeCodeModels,
  listedSelection: gajaeCodeListedSelection,
  promptSignedOut: async (error, request, sessionId) =>
    errorCode(error) === 'model_not_selected' && (await gajaeCodeSignedOut(request, sessionId)),
  // GJC gave up on a prompt whose session host went away.
  sessionLost: (error) => errorCode(error) === 'prompt_abandoned',
  sessionAttached: async (request, sessionId) =>
    !refusalSchema.safeParse(await query(request, sessionId, 'session.metadata')).success,
  sessionHost: readGajaeCodeSessionHost,
  hasBackgroundWork: async (request, sessionId) => {
    const jobs = jobsSchema.parse(await query(request, sessionId, 'runtime.jobs.list')).page
      .items[0]
    return (
      jobs !== undefined &&
      (jobs.running.length > 0 ||
        jobs.delivery.queued > 0 ||
        jobs.delivery.delivering ||
        jobs.delivery.pendingJobIds.length > 0)
    )
  }
}
