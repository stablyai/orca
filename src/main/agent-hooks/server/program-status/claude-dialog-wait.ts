import type {
  ClaudeToolRequest,
  ClaudeToolRequestFields
} from '#shared/agent-hook-listener/claude-tool-request-identity'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  normalizeOptionalField
} from '#shared/agent-status/contracts/agent-status-field-normalization'
import type { ParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import { isAskUserQuestionTool } from '#shared/agent-status/lifecycle/agent-question-answered-intent'
import type { ProgramStatusFacet } from '#shared/program-status/facet'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { ProgramDialog } from './facet-store'

const CALL_ENDED_EVENTS = new Set([
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'ElicitationResult'
])
// Claude shows a command whole or, past about 300 characters, not at all.
const DIALOG_INPUT_MAX_LENGTH = 400

/** How well a tool call fits the dialog Claude reports, as in `approve Bash: rm -rf build`: 0 not at all, 1 by its
 *  name, 2 by its input (Claude calls WebFetch "Fetch"), 3 by both. A different input is a different call. */
function dialogFit(
  dialog: ProgramStatusFacet,
  { toolName, toolInput }: Pick<ClaudeToolRequestFields, 'toolName' | 'toolInput'>,
  maxLength = DIALOG_INPUT_MAX_LENGTH
): number {
  if (dialog.kind === 'question') {
    return isAskUserQuestionTool(toolName) ? 3 : 0
  }
  const [, name = '', shown = ''] = /^approve ([^:]+)(?::(.*))?$/s.exec(dialog.message ?? '') ?? []
  const sameName = name !== '' && name === toolName ? 1 : 0
  const asked = normalizeOptionalField(shown, maxLength)
  const called = normalizeOptionalField(toolInput, maxLength)
  if (asked === undefined || called === undefined) {
    return sameName
  }
  return asked === called ? sameName + 2 : 0
}

/** The same for a status row or a hook's payload, whose input was cut to a preview. */
function dialogFitsPayload(dialog: ProgramStatusFacet, payload: ParsedAgentStatusPayload): number {
  return dialogFit(dialog, payload, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
}

/** Ties a dialog to the call it asks about while that call is still open. Two calls alike in both count; two
 *  that share only a name tie it to neither, since a sibling's end would hide a dialog still on screen. */
export function bindClaudeDialog(
  dialog: ProgramDialog,
  openCalls: readonly ClaudeToolRequest[]
): void {
  const fits = openCalls.map((call) => dialogFit(dialog.report, call))
  const best = Math.max(1, ...fits)
  const calls = openCalls.flatMap((call, index) =>
    call.kind === 'tool' && fits[index] === best ? [call.toolUseId] : []
  )
  dialog.calls = best === 1 && calls.length > 1 ? [] : calls
}

/** Whether a Claude hook shows that the dialog its terminal still reports is over. Claude's next report says so
 *  too, but the hook can land first. `openCalls` are undefined for a relayed pane, whose host tracks them. */
export function claudeHookEndsDialog(
  previous: EnrichedAgentHookEventPayload | undefined,
  { payload, opensTurn, hookEventName }: AgentHookEventPayload,
  dialog: ProgramDialog,
  openCalls: readonly ClaudeToolRequest[] | undefined
): boolean {
  if (payload.agentType !== 'claude') {
    return false
  }
  if (payload.state === 'done' || opensTurn === true || hookEventName === 'UserPromptSubmit') {
    return true
  }
  if (openCalls) {
    const open = new Set(openCalls.map((call) => (call.kind === 'tool' ? call.toolUseId : null)))
    if (
      dialog.calls?.some((id) => !open.has(id)) ||
      (open.size === 0 && CALL_ENDED_EVENTS.has(hookEventName ?? ''))
    ) {
      return true
    }
  } else if (hookEventName === 'PostToolUse' && dialogFitsPayload(dialog.report, payload) > 1) {
    return true
  }
  // The hook's own wait was answered elsewhere, such as from Orca's approval card.
  return (
    payload.state === 'working' &&
    previous?.observation?.origin === 'hook' &&
    previous.payload.state === 'waiting' &&
    dialogFitsPayload(dialog.report, previous.payload) > 0
  )
}

/** A sibling tool's hook says nothing about the dialog Claude still reports open. */
export function claudeWaitKeptByHook(
  previous: EnrichedAgentHookEventPayload,
  { payload }: AgentHookEventPayload,
  dialog: ProgramDialog | undefined
): ParsedAgentStatusPayload | undefined {
  const row = previous.payload
  if (
    !dialog ||
    row.agentType !== 'claude' ||
    row.state !== 'waiting' ||
    payload.agentType !== 'claude'
  ) {
    return undefined
  }
  const fromProgram = previous.observation?.origin === 'osc'
  if (payload === row) {
    return fromProgram ? row : undefined
  }
  if (payload.state !== 'working') {
    return undefined
  }
  const { workingMode: _mode, permissionSettled: _settled, ...progress } = payload
  return {
    ...progress,
    state: 'waiting',
    // A hook's wait that ended uncovers the next queued dialog, which only Claude's report names.
    toolName: fromProgram ? row.toolName : undefined,
    toolInput: fromProgram ? row.toolInput : dialog.report.message,
    // A finished lead is not the one asking; its helper is.
    mainAgent: payload.mainAgent?.state === 'done' ? payload.mainAgent : row.mainAgent
  }
}
