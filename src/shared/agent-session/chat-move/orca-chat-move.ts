/** The host moves an Orca chat to another workspace (agentSession.move); an older host cannot. */
export const AGENT_SESSION_MOVE_RUNTIME_CAPABILITY = 'agentSession.move.v1' as const

/** The host can stop an idle open chat and move it (agentSession.move with `closeOpen`). */
export const AGENT_SESSION_MOVE_OPEN_RUNTIME_CAPABILITY = 'agentSession.move.open.v1' as const

/** `busy`: the chat is replying or has messages waiting; `not-loaded`: its tab is not loaded, so
 *  idle can't be proven; `open`: the chat runs or shows a tab; `other-host`: the target lives on another machine or WSL
 *  distro; `floating`: the target is not a project; the rest as for delete. */
export type OrcaChatMoveRefusal =
  | 'open'
  | 'busy'
  | 'not-loaded'
  | 'starting'
  | 'other-host'
  | 'floating'
  | 'workers'
  | 'group'
  | 'home'
  | 'not-found'
  | 'unsupported'
  | 'unavailable'

export type OrcaChatMoveResult =
  | { outcome: 'moved'; workspaceId: string; sessionIds: string[] }
  | { outcome: 'unchanged'; workspaceId: string }
  // `closed`: the move had already stopped the chat's tab, so the caller reopens it where it was.
  | { outcome: 'refused'; reason: OrcaChatMoveRefusal; closed?: true }

type ChatMoveTranslate = (key: string, fallback: string) => string

/** What a refused move says, in the app and the CLI. */
export function orcaChatMoveRefusalText(t: ChatMoveTranslate, reason: OrcaChatMoveRefusal): string {
  switch (reason) {
    case 'open':
      return t('chats.move.open', 'Close the chat before moving it')
    case 'busy':
      return t('chats.move.busy', 'Stop the reply first, then move the chat')
    case 'not-loaded':
      return t('chats.move.notLoaded', 'Open the chat once, then move it')
    case 'starting':
      return t('chats.move.starting', 'Wait for the chat to finish starting, then move it')
    case 'other-host':
      return t('chats.move.otherHost', 'A chat can only move to a project on the same host')
    case 'floating':
      return t('chats.move.floating', 'Pick a project to move the chat to')
    case 'workers':
      return t('chats.move.workerOwed', 'An orchestration still waits on this chat')
    case 'group':
      return t('chats.move.groupRoom', "A group room's chat can't be moved")
    case 'home':
      return t('chats.move.home', "A managed agent's Home Chat can't be moved")
    case 'not-found':
      return t('chats.move.notFound', 'This chat is no longer on this host')
    case 'unsupported':
      return t('chats.move.unsupported', "This agent's chats can't be moved yet")
    case 'unavailable':
      return t('chats.move.failed', "Couldn't move the chat")
  }
}
