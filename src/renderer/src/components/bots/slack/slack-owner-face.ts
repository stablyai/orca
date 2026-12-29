import type { Bot } from '#shared/bot-types'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'

type Installed = Extract<ConnectorBotSlackState, { state: 'installed' }>

/** The owner's own row in a workspace. The cloud says `needsOwner` only while it offers the link. */
export type SlackOwnerFace =
  | { kind: 'link' }
  | { kind: 'person'; name: string; avatarUrl?: string | null; known: boolean; unlinked: boolean }

/** `owner`: how the list names the owner without Slack, e.g. You. */
export function slackOwnerFace(
  slack: Pick<Installed, 'needsOwner' | 'poster'>,
  shareViewer: Bot['shareViewer'],
  owner: string
): SlackOwnerFace {
  if (slack.needsOwner) {
    return shareViewer
      ? { kind: 'person', name: shareViewer.ownerName || owner, known: false, unlinked: true }
      : { kind: 'link' }
  }
  const { poster } = slack
  return poster?.userId
    ? { kind: 'person', ...poster, known: true, unlinked: false }
    : { kind: 'person', name: owner, known: false, unlinked: false }
}
