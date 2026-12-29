import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import { truncateToolDetail } from '#shared/native-chat/tools/native-chat-tool-summary'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import { acpPermissionPresentation } from '../requests/acp-timeline-requests'
import type { AcpDialect, AcpDialectNotification, AcpRequestPresentation } from './acp-dialect'
import { ACP_EXTENSION_SESSION_STEERING } from './acp-steering-dialect'

const SHELL_FAILURE = /^(?:([\s\S]*)\n)?Command failed with exit code: (-?\d+)\.$/u
const SHELL_SILENT_SUCCESS = 'Command executed successfully.'
const busyDataSchema = lazyZodSchema(() => z.looseObject({ code: z.literal('turn.agent_busy') }))
const emptyAnonymousThought = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    update: z.strictObject({
      sessionUpdate: z.literal('agent_thought_chunk'),
      messageId: z.null().optional(),
      content: z.strictObject({ type: z.literal('text'), text: z.literal('') }),
      _meta: z.null().optional()
    })
  })
)

// Kimi posts a background compaction's outcome as an anonymous message after /compact has replied.
const compactionOutcome = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    update: z.strictObject({
      sessionUpdate: z.literal('agent_message_chunk'),
      messageId: z.null().optional(),
      content: z.strictObject({
        type: z.literal('text'),
        text: z.string().startsWith('Compaction ')
      }),
      _meta: z.null().optional()
    })
  })
)

function kimiNotification(method: string, params: unknown): AcpDialectNotification | undefined {
  if (method !== 'session/update') {
    return undefined
  }
  if (emptyAnonymousThought.safeParse(params).success) {
    return { disposition: 'ignore' }
  }
  const outcome = compactionOutcome.safeParse(params).data?.update.content.text
  if (outcome?.startsWith('Compaction completed.\n- Messages compacted: ')) {
    return { disposition: 'map', compactionReport: true, opensWakeTurn: false }
  }
  return outcome === 'Compaction cancelled.' || outcome?.startsWith('Compaction failed: ')
    ? { disposition: 'map', opensWakeTurn: false }
    : undefined
}

/** `thought_<turn>_<step>[_<retry>]_<block>`: some providers open a new block for every delta. */
const THOUGHT_BLOCK = /((?:^|:)thought_\d+_\d+(?:_\d+)?)_\d+$/

// Kimi's Bash result is one string: output, then a failure line on a non-zero exit.
function shellResult(
  output: string,
  status: ToolCallUpdate['status']
): { stdout: string; exitCode: number } | null {
  if (status === 'completed') {
    return output === SHELL_SILENT_SUCCESS ? { stdout: '', exitCode: 0 } : null
  }
  const failure = status === 'failed' ? SHELL_FAILURE.exec(output) : null
  if (!failure) {
    return null
  }
  const exitCode = Number(failure[2])
  const stdout = failure[1] ?? ''
  return { stdout: stdout === `Process exited with code ${exitCode}` ? '' : stdout, exitCode }
}

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  // A running call's text is its streamed arguments, not output.
  if (update.status === 'pending' || update.status === 'in_progress') {
    return {
      ...update,
      // Kimi reports in_progress while still streaming arguments; only the real start carries rawInput.
      status: update.rawInput === undefined ? 'pending' : update.status,
      content: update.content?.filter(
        (block) => !(block.type === 'content' && block.content.type === 'text')
      )
    }
  }
  const output = update.rawOutput
  const shell = typeof output === 'string' ? shellResult(output, update.status) : null
  if (!shell) {
    return update
  }
  return {
    ...update,
    rawOutput: shell,
    content: update.content?.filter(
      (block) =>
        !(
          block.type === 'content' &&
          block.content.type === 'text' &&
          block.content.text === output
        )
    )
  }
}

const APPROVAL_ACTION = /^Requesting approval to (.+)$/su
const ACTION_MAX_CHARS = 512

// Approvals are titled with the bare tool name; the command or path is only in this action line.
function approvalRequest(method: string, params: unknown): AcpRequestPresentation | undefined {
  const request =
    method === 'session/request_permission' ? readAcpPermissionRequest(params, () => {}) : null
  const action = request?.toolCall.content
    ?.map((block) =>
      block.type === 'content' && block.content.type === 'text'
        ? APPROVAL_ACTION.exec(block.content.text)?.[1]
        : undefined
    )
    .find((text) => text?.trim())
  if (!action) {
    return undefined
  }
  const isCommand = isCommandToolName(request?.toolCall.title ?? '')
  const about = isCommand ? undefined : sliceAtCodeUnitLimit(action.trim(), ACTION_MAX_CHARS)
  const presented = acpPermissionPresentation(params, about)
  if (isCommand && presented.body.kind === 'approval') {
    presented.body.detail = truncateToolDetail(action)
  }
  return presented
}

export const KIMI_ACP_DIALECT: AcpDialect = {
  // Kimi 2.11+ advertises steering, but only session/prompt runs slash commands.
  sessionSteering: { ...ACP_EXTENSION_SESSION_STEERING, live: true, injectsCommandsAsText: true },
  // Kimi reports thought_level only for the running model; probe the others when picked.
  probesModelEfforts: 'on-demand',
  // Without forms, Kimi drops every question after the first and offers no free-text answer.
  clientCapabilities: { elicitation: { form: {} } },
  messageRowId: (messageId) => messageId.replace(THOUGHT_BLOCK, '$1'),
  normalizeToolUpdate,
  // Kimi can forward an empty reasoning field beside each answer delta.
  notification: kimiNotification,
  request: approvalRequest,
  // A background task's completion starts an internal turn that refuses prompts until it ends.
  promptBusy: (error) => error.code === -32600 && busyDataSchema.safeParse(error.data).success,
  // Follow-up updates from Kimi's internal turns arrive after session/prompt resolves.
  reactiveWakeups: true,
  usageEndsAgentTurn: true,
  // Kimi (through 2.11.0) drops a detached call's result once its prompt has settled.
  wakeSettlesBackgroundTasks: true,
  detachedCallsReportNoEnd: true,
  // User and project skills arrive as `skill:<name>`; built-in skills keep bare command names.
  skillDescription: ({ name, description }) => (name.startsWith('skill:') ? description : null)
}
