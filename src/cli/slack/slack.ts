// `orca slack`: Slack registration on the shared chat-app CLI engine, keeping Slack extras local.
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { CORE_CHAT_VERBS, refSourceOf } from '../../shared/connectors/chat-app-registry'
import {
  callChatAct,
  createChatAppHandlers,
  refuseWrongSource,
  type ActResponse,
  type ChatActParams
} from '../chat-apps/chat-app-cli'
import { RuntimeClientError } from '../runtime/connection/types'
import { actionArgs, type SlackExtraVerb, type SlackVerb } from './slack-action-args'
import { formatActionResult, formatSlackFindLine } from './slack-action-format'
import { slackReadRefusal } from './slack-read-refusal'

const FIND_FORMS =
  "Look a channel or person up with `orca slack find <#channel, link or @name>`, or search messages with `orca slack find --search '<words>' [--workspace <name>]`."

export function refuseOtherSource(input: string | undefined): void {
  refuseWrongSource('slack', input)
}

/** A search runs in a workspace, named by --workspace when no place is given; with neither, the host
 *  searches the workspace of the conversation the run answers. */
function refOf(
  verb: SlackVerb,
  flags: HandlerContext['flags'],
  refFlag: 'ref' | 'query'
): string | undefined {
  if (verb !== 'find') {
    return getRequiredStringFlag(flags, refFlag)
  }
  const query = flags.get(refFlag)
  const search = flags.get('search')
  if (query === true || search === true || (query === undefined && search === undefined)) {
    throw new RuntimeClientError('invalid_argument', FIND_FORMS)
  }
  if (query !== undefined) {
    return getRequiredStringFlag(flags, refFlag)
  }
  const workspace = getPresentNonBlankStringFlag(flags, 'workspace')
  flags.delete('workspace')
  return workspace
}

function explainSlackRefusal(
  params: ChatActParams,
  failure: Extract<ActResponse, { ok: false }>
): RuntimeClientError | null {
  const refSource = params.ref !== undefined ? refSourceOf(params.ref) : null
  const isSlackRead =
    params.verb === 'read' &&
    params.ref !== undefined &&
    (refSource === null || refSource === 'slack')
  if (!isSlackRead) {
    return null
  }
  const explained = slackReadRefusal(failure.message, failure.reason, failure.scope)
  return new RuntimeClientError(failure.refusal, explained.message, explained.data)
}

/** One connector.act call for Slack; preserves typed Slack read explanations. */
export function callAct(client: HandlerContext['client'], params: ChatActParams) {
  return callChatAct(client, params, { command: 'slack', explainRefusal: explainSlackRefusal })
}

export const SLACK_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers<SlackExtraVerb>(
  {
    source: 'slack',
    command: 'slack',
    verbs: CORE_CHAT_VERBS,
    extraVerbs: ['pin', 'canvas', 'list', 'scheduled'],
    refOf,
    actionArgs,
    formatFindLine: formatSlackFindLine,
    formatResult: (verb, result) => formatActionResult(verb, result),
    explainRefusal: explainSlackRefusal
  }
)
