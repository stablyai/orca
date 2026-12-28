import type {
  ClaudeToolRequest,
  ClaudeToolRequestFields
} from '#shared/agent-hook-listener/claude-tool-request-identity'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { AGENT_STATUS_TOOL_INPUT_MAX_LENGTH } from '#shared/agent-status/contracts/agent-status-field-normalization'
import type { ParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import { isAskUserQuestionTool } from '#shared/agent-status/lifecycle/agent-question-answered-intent'
import type { ProgramStatusFacet } from '#shared/program-status/facet'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { ProgramDialog } from './facet-store'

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

/** How well a tool call fits the dialog Claude reports: 0 not at all, 1 by its tool, 2 by its input as well.
 *  Another tool or a different input is a different call, even on the same file. */
function dialogFit(
  dialog: ProgramStatusFacet,
  { toolName, toolInput = '' }: Pick<ClaudeToolRequestFields, 'toolName' | 'toolInput'>,
  isPreview = false
): number {
  if (dialog.kind === 'question') {
    return isAskUserQuestionTool(toolName) ? 2 : 0
  }
  const { name, input } = readDialog(dialog)
  if (name === undefined || name !== toolName) {
    return 0
  }
  const called = foldWhitespace(toolInput)
  if (input === '' || called === '') {
    return 1
  }
  const shownIsCut = input.endsWith('…') && called.startsWith(input.slice(0, -1))
  const calledIsCut =
    isPreview && toolInput.length >= AGENT_STATUS_TOOL_INPUT_MAX_LENGTH && input.startsWith(called)
  return input === called || shownIsCut || calledIsCut ? 2 : 0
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
 *  too, but the hook can land first. `openCalls` are undefined for a relayed pane, whose host tracks them: a
 *  result there can't be told from its twin's, so that dialog waits for Claude's report. */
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
    const isOpen = (id: string) =>
      openCalls.some((call) => call.kind === 'tool' && call.toolUseId === id)
    if (dialog.calls?.length) {
      // Of two calls alike, the one that ended may not be the one Claude asks about.
      if (!dialog.calls.some(isOpen)) {
        return true
      }
    } else if (
      hookEventName === 'ElicitationResult' &&
      readDialog(dialog.report).name === undefined &&
      openCalls.every((call) => call.kind === 'tool')
    ) {
      return true
    }
  }
  // The hook's own wait was answered elsewhere, such as from Orca's approval card.
  return (
    payload.state === 'working' &&
    previous?.observation?.origin === 'hook' &&
    previous.payload.state === 'waiting' &&
    dialogFit(dialog.report, previous.payload, true) > 0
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
