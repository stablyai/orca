import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'

/** Room history as it reads now: each edited post and reply in its new words. */
export function withGroupPostEdits(
  groups: BotGroupRuntime,
  history: BotGroupMessage[],
  completed: Map<string, string>
): {
  history: BotGroupMessage[]
  completed: Map<string, string>
  editedAt?: ReadonlyMap<string, number>
} {
  if (history.length === 0 && completed.size === 0) {
    return { history, completed }
  }
  const edits = groups.db.botGroups.marks.readBotGroupEdits([
    ...history.map((message) => message.id),
    ...completed.keys()
  ])
  if (edits.size === 0) {
    return { history, completed }
  }
  return {
    history: history.map((message) => withGroupPostEdit(message, edits)),
    completed: new Map([...completed].map(([id, text]) => [id, edits.get(id)?.text ?? text])),
    editedAt: new Map([...edits].map(([id, { at }]) => [id, at]))
  }
}

function withGroupPostEdit(
  message: BotGroupMessage,
  edits: ReadonlyMap<string, { text: string }>
): BotGroupMessage {
  const text = edits.get(message.id)?.text
  return text === undefined ? message : { ...message, text }
}
