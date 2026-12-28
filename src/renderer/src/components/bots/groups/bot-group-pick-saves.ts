// The agent picks still being saved on rooms' member chats. A room tab unmounts its composer as soon as
// another tab shows, so they live here for the composer that opens the room next.

export type BotGroupMemberChat = { hostId: string; sessionId: string }

/** One member chat's pick, as it is saved. */
export type PickSave = {
  chat: string
  /** The agent the host last confirmed for the chat, which it stays on if the pick fails. */
  kept: { agent: string }
  /** Resolves with the host's answer, or at once when a newer pick replaces this one. */
  done: Promise<boolean>
  replace: () => void
}

/** Every pick links to the one made after it, so a post sees later picks and settled ones are freed. */
type PickLink = { save?: PickSave; next?: PickLink; followed: Promise<void>; follow: () => void }

function pickLink(save?: PickSave): PickLink {
  let follow = (): void => {}
  const followed = new Promise<void>((resolve) => {
    follow = resolve
  })
  return { save, followed, follow }
}

const saving = new Map<string, PickSave>()
let newest = pickLink()

const chatKey = ({ hostId, sessionId }: BotGroupMemberChat): string =>
  JSON.stringify([hostId, sessionId])

export function trackPickSave(
  member: BotGroupMemberChat,
  agents: { picked: string; confirmed: string },
  saved: Promise<boolean>
): void {
  const chat = chatKey(member)
  const earlier = saving.get(chat)
  const kept = earlier?.kept ?? { agent: agents.confirmed }
  let replace = (): void => {}
  const replaced = new Promise<boolean>((resolve) => {
    replace = () => resolve(true)
  })
  const save: PickSave = { chat, kept, done: Promise.race([saved, replaced]), replace }
  void saved.then((ok) => {
    if (ok) {
      kept.agent = agents.picked
    }
    if (saving.get(chat) === save) {
      saving.delete(chat)
    }
  })
  earlier?.replace()
  saving.set(chat, save)
  const link = pickLink(save)
  newest.next = link
  newest.follow()
  newest = link
}

/** Resolves when any chat's agent is next picked. */
export const nextPickMade = (): Promise<void> => newest.followed

/** Reads each chat's latest pick: one unsaved when this is called, or any made after it. */
export function watchPickSaves(members: readonly BotGroupMemberChat[]): () => PickSave[] {
  const chats = new Set(members.map(chatKey))
  const latest = new Map<string, PickSave>()
  for (const chat of chats) {
    const save = saving.get(chat)
    if (save) {
      latest.set(chat, save)
    }
  }
  let seen = newest
  return () => {
    while (seen.next) {
      seen = seen.next
      if (seen.save && chats.has(seen.save.chat)) {
        latest.set(seen.save.chat, seen.save)
      }
    }
    return [...latest.values()]
  }
}
