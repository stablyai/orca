import {
  hasReachedAppVersion,
  isPrereleaseAppVersion
} from '#shared/app-lifecycle/identity/app-version'
import type { ToolCallContent, ToolCallUpdate } from '../generated/acp-protocol.generated'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import { acpPermissionPresentation } from '../requests/acp-timeline-requests'
import { acpReplyNoticeFailure } from './acp-reply-notice-failure'
import { hermesChildUpdate } from './hermes-child-sessions'
import type { AcpCompactionReply, AcpDialect, AcpRequestPresentation } from './acp-dialect'

const TOOL_TITLE = /^([a-z][a-z0-9_]*)(?::\s+([\s\S]+)|$)/u
// oxlint-disable-next-line no-control-regex -- Python str.strip() consumes U+001C-U+001F and keeps U+FEFF.
const STEER_SPACE = /[\p{White_Space}\u001C-\u001F]/u
const COMMAND_PREVIEW = /^\$ ([\s\S]+)$/u
// Hermes renders a terminal result as markdown bullets: output (when any), exit code, then notes.
// Other notes, such as where truncated output was saved, keep Hermes' own rendering.
const TERMINAL_RESULT =
  /^terminal result\n(?:- \*\*output:\*\* ([\s\S]*?)\n)?- \*\*exit_code:\*\* (-?\d+)(?:\n- \*\*(?:approval|error):\*\* [^\n]*)*$/u
const EXIT_CODE_LINE = '\n- **exit_code:** '
// Hermes' own notice, never the model's words: it opens the reply of a prompt it refused.
const NO_PROVIDER = /^(?:\u26A0\uFE0F )?Hermes is not connected to any AI provider yet\./u
const COMPRESSION_SKIPPED =
  /^(?:No changes from compression|Compression refused|Compression skipped|Nothing to compress|Preview\b)/u
const COMPRESSION_FAILED = /^(?:\u274C |\u26A0\uFE0F )?Compression (?:aborted|failed)\b/u
// Questions and model-switch confirmations arrive as permission requests; only the person answers.
const DECISION_REQUEST = /^(?:clarify|model-confirm)-/u
// Hermes's _idle_control refuses edit-policy mutations with -32603 while a turn is running.
const MODE_CHANGE_BUSY = /\bwhen the session is idle\b/iu

function textBlock(block: ToolCallContent): string | undefined {
  return block.type === 'content' && block.content.type === 'text' ? block.content.text : undefined
}

function firstText(update: ToolCallUpdate): string | undefined {
  return update.content?.map(textBlock).find(Boolean)
}

function withoutText(update: ToolCallUpdate, text: string): ToolCallContent[] | undefined {
  return update.content?.filter((block) => textBlock(block) !== text)
}

// Calls carry no arguments: a command is only in its `$ <command>` preview, a target only in locations.
function runningCall(update: ToolCallUpdate): ToolCallUpdate {
  if (update.rawInput !== undefined) {
    return update
  }
  const preview = update.kind === 'execute' ? firstText(update) : undefined
  const command = preview ? COMMAND_PREVIEW.exec(preview)?.[1] : undefined
  if (preview && command) {
    return { ...update, rawInput: { command }, content: withoutText(update, preview) }
  }
  const path = update.locations?.[0]?.path
  if (path) {
    return { ...update, rawInput: { path } }
  }
  // Some calls name their target only in the title, which `toolName` reduces to the tool.
  const target = update.title ? TOOL_TITLE.exec(update.title)?.[2] : undefined
  return target ? { ...update, rawInput: target } : update
}

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  if (update.status !== 'completed' && update.status !== 'failed') {
    return runningCall(update)
  }
  const text = firstText(update)
  // Output that prints the exit-code line itself is ambiguous; keep Hermes' own rendering.
  const result =
    text?.startsWith('terminal result\n') &&
    text.indexOf(EXIT_CODE_LINE) === text.lastIndexOf(EXIT_CODE_LINE)
      ? TERMINAL_RESULT.exec(text)
      : null
  if (!text || !result) {
    return update
  }
  return {
    ...update,
    rawOutput: { stdout: result[1] ?? '', exitCode: Number(result[2]) },
    content: withoutText(update, text)
  }
}

function compactionReply(text: string): AcpCompactionReply | undefined {
  const reply = text.trim()
  return COMPRESSION_SKIPPED.test(reply)
    ? { outcome: 'skipped', detail: reply }
    : COMPRESSION_FAILED.test(reply)
      ? { outcome: 'failed', detail: reply }
      : undefined
}

function permissionToolCallId(method: string, params: unknown): string | undefined {
  return method === 'session/request_permission'
    ? readAcpPermissionRequest(params, () => {})?.toolCall.toolCallId
    : undefined
}

function decisionRequest(method: string, params: unknown): AcpRequestPresentation | undefined {
  const toolCallId = permissionToolCallId(method, params)
  return toolCallId && DECISION_REQUEST.test(toolCallId)
    ? acpPermissionPresentation(params)
    : undefined
}

// Hermes drops a timed-out approval or question without `$/cancel_request`, and its turn cannot end
// while one still waits; a model-switch confirmation belongs to no turn.
function requestEndsWithPrompt(method: string, params: unknown): boolean {
  const toolCallId = permissionToolCallId(method, params)
  return toolCallId !== undefined && !toolCallId.startsWith('model-confirm-')
}

export const HERMES_ACP_DIALECT: AcpDialect = {
  // Opt into ACP RFD #1992 subagent_update events once Hermes ships them (NousResearch/hermes-agent#137380).
  clientCapabilities: { subagents: {} },
  steerCommand: {
    mailReply(text) {
      // Hermes can finish a refused slash command with a normal end_turn.
      if (text.startsWith('⚠️ Steer failed: ')) {
        return 'failed'
      }
      if (/^No active turn \u2014 queued for the next turn\. \(\d+ queued\)\n?$/u.test(text)) {
        return 'queued'
      }
      return undefined
    },
    preservesMail({ agentInfo }) {
      // Earlier Hermes ACP drops a queued steer when the turn ends without another tool result.
      const version = agentInfo?.version
      return !!version && hasReachedAppVersion(version, '1.0.1') && !isPrereleaseAppVersion(version)
    },
    receipt(text) {
      // Match Python's 80-code-point preview, including astral characters and line breaks.
      let end = text.length
      while (end > 0 && STEER_SPACE.test(text.charAt(end - 1))) {
        end -= 1
      }
      const preview = text.slice(0, end).replace(/^(.{80}).+$/su, '$1...')
      return `⏩ Steer queued for the active turn: ${preview}`
    }
  },
  normalizeToolUpdate,
  // Titles are `<tool>: <preview>`; the preview is the call's input, not its name.
  toolName: (update) => (update.title ? TOOL_TITLE.exec(update.title)?.[1] : undefined),
  // A signed-out prompt replies with this sentence, then fails with a generic admitted_turn_failed.
  notification: (method, params) =>
    hermesChildUpdate(method, params) ??
    acpReplyNoticeFailure(method, params, NO_PROVIDER, { notSignedIn: true }),
  compactCommand: '/compress',
  // Orca's /compact runs /compress, and /reset would empty the session under the chat's transcript.
  withheldCommands: ['compress', 'reset'],
  compactionReply,
  request: decisionRequest,
  requestEndsWithPrompt,
  reopenMovesSession: true,
  keepStricterAdoptedMode: true,
  modeChangeBusy: (error) => error.code === -32603 && MODE_CHANGE_BUSY.test(error.message)
}
