import type { ConnectorPrompt } from '#shared/connectors/connector-cloud-contract'
import type { ChatConnected } from '#shared/plugins/workers/plugin-chat-protocol'
import { toSafeDisplayBlock } from '#shared/text/display-text-safety'
import { fenced } from '../../external-conversations/external-conversation-approval-summary'
import { toPosts } from './chat-app-post-text'

type Option = { label: string; description?: string }

/** A longer choice is read in the list, as an app may cut a button. */
const MOST_ON_BUTTON = 40
/** How Orca marks where words are missing. */
const CUT = /\n(?:… \(truncated\)|\[Orca: output truncated)/

/** More than `toSafeDisplayBlock` takes away: some of these join letters, but none belongs in a command. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\u2800]/u

export const isAllOnButtons = (options: readonly Option[]): boolean =>
  options.every((it) => !it.description && it.label.length <= MOST_ON_BUTTON)

/** All that somebody decides on, sign by sign in one post; null when a part would be missing or hidden. */
export async function approvalInOnePost(
  prompt: Exclude<ConnectorPrompt, { kind: 'unsupported' }>,
  text: string,
  limits: ChatConnected['limits']['text']
): Promise<string | null> {
  const { options } = prompt
  const list = options.map(({ label, description }) =>
    [`\u2022 ${label}`, description].filter(Boolean).join(': ')
  )
  const all = [text, ...list].join('\n')
  if (
    (prompt.kind === 'approval' && prompt.isPartial) ||
    CUT.test(all) ||
    UNSEEN.test(all) ||
    toSafeDisplayBlock(all) !== all.trim()
  ) {
    return null
  }
  const block = fenced(isAllOnButtons(options) ? text : `${text}\n\n${list.join('\n')}`)
  return (await toPosts(block, limits))[0] === block ? block : null
}
