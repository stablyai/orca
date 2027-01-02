import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { AGENT_STATUS_TOOL_INPUT_MAX_LENGTH } from '#shared/agent-status/contracts/agent-status-field-normalization'
import {
  statusHarnessOf,
  type ParsedAgentStatusPayload
} from '#shared/agent-status/contracts/agent-status-types'
import { isAskUserQuestionTool } from '#shared/agent-status/lifecycle/agent-question-answered-intent'
import type { ProgramStatusFacet } from '#shared/program-status/facet'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { ProgramDialog } from './facet-store'

// Claude reports a dialog 30-80 ms after the tool call; its PermissionRequest hook, which names the tool, lands beside it.
export const CLAUDE_WAIT_HOOK_GRACE_MS = 1500

/** Where the name in Claude's dialog is not the tool's. */
const TOOL_BY_DIALOG_NAME: ReadonlyMap<string, string> = new Map([
  ['Update', 'Edit'],
  ['Create', 'Edit'],
  ['Edit Notebook', 'NotebookEdit'],
  ['Fetch', 'WebFetch'],
  ['Web Search', 'WebSearch']
])

/** The tool and input in a report such as `approve Bash: rm -rf build`. Claude folds whitespace, and shows an
 *  input over about 700 characters not at all; Orca cuts the message at 400. */
function readDialog({ message = '' }: ProgramStatusFacet): { name?: string; input: string } {
  const [, name, input = ''] = /^approve ([^:]+)(?::(.*))?$/s.exec(message) ?? []
  return { name: name && (TOOL_BY_DIALOG_NAME.get(name) ?? name), input: foldWhitespace(input) }
}

function foldWhitespace(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim()
}

/** Whether a dialog may be the one a hook's payload waited on; the payload's input was cut to a preview. */
function mayAskAbout(
  dialog: ProgramStatusFacet,
  { toolName, toolInput = '' }: ParsedAgentStatusPayload
): boolean {
  if (dialog.kind === 'question') {
    return isAskUserQuestionTool(toolName)
  }
  const { name, input } = readDialog(dialog)
  const called = foldWhitespace(toolInput)
  return (
    name !== undefined &&
    name === toolName &&
    (input === '' ||
      called === '' ||
      input === called ||
      (toolInput.length >= AGENT_STATUS_TOOL_INPUT_MAX_LENGTH && input.startsWith(called)))
  )
}

/** Whether a Claude hook shows that the dialog its terminal still reports is over. A tool's result never does:
 *  Claude reports the answer first, and the asked call may be a twin whose own hook has yet to land. */
export function claudeHookEndsDialog(
  previous: EnrichedAgentHookEventPayload | undefined,
  { payload, opensTurn, hookEventName }: AgentHookEventPayload,
  { report }: ProgramDialog
): boolean {
  if (statusHarnessOf(payload) !== 'claude') {
    return false
  }
  if (payload.state === 'done' || opensTurn === true || hookEventName === 'UserPromptSubmit') {
    return true
  }
  // The hook's own wait was answered elsewhere, such as from Orca's approval card. A dialog that opened well after
  // that wait is the next one.
  return (
    payload.state === 'working' &&
    previous?.observation?.origin === 'hook' &&
    previous.payload.agentType === payload.agentType &&
    previous.payload.state === 'waiting' &&
    report.observedAt <= previous.receivedAt + CLAUDE_WAIT_HOOK_GRACE_MS &&
    mayAskAbout(report, previous.payload)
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
    statusHarnessOf(row) !== 'claude' ||
    row.state !== 'waiting' ||
    statusHarnessOf(payload) !== 'claude' ||
    payload.agentType !== row.agentType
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
  const {
    workingMode: _mode,
    passiveWaitReason: _reason,
    permissionSettled: _settled,
    ...progress
  } = payload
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
