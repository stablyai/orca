// Slack-specific formatting (mention hints and native pin/canvas/list/scheduled); core verbs delegate to chat-app-cli.
import {
  formatCoreActionResult,
  formatSaved,
  refViewLine,
  type ActionResult,
  type RefView
} from '../chat-apps/chat-app-cli'
import type { SlackVerb } from './slack-action-args'

export { formatSaved, type ActionResult }

// A Slack person ref also shows how a post mentions them and that posting to the ref DMs them.
const PERSON_REF = /^slack:[^:]+:user:([UW][A-Z0-9]+)$/
export const formatSlackFindLine = (view: RefView): string => {
  const id = PERSON_REF.exec(view.ref)?.[1]
  return id
    ? `${refViewLine(view)} · mention with <@${id}>, post to it to DM them`
    : refViewLine(view)
}

export function formatActionResult(verb: SlackVerb | 'attach', result: ActionResult): string {
  switch (verb) {
    case 'pin':
      return result.target ? refViewLine(result.target) : 'Done.'
    case 'canvas':
    case 'list':
      return [
        result.target ? `Made: ${refViewLine(result.target)}` : 'Made.',
        ...(result.url ? [`Link: ${result.url}`] : []),
        ...(result.note ? [result.note] : [])
      ].join('\n')
    case 'scheduled':
      return [
        ...(result.target ? [refViewLine(result.target)] : []),
        result.note ?? 'Nothing is scheduled there.'
      ].join('\n')
    case 'find':
    case 'check':
    case 'read':
    case 'post':
    case 'attach':
    case 'react':
    case 'edit':
    case 'delete':
      return formatCoreActionResult(verb, result, { formatFindLine: formatSlackFindLine })
  }
}
