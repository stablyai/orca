// What the Bots section's rows read of a live "Reveal current" request.
import { createContext, useContext, useEffect } from 'react'
import type { BotSidebarChatView } from '../../../../../shared/bots/sidebar/bot-sidebar-tree'
import type { SidebarBotsRevealTarget } from '../../../../../shared/sidebar-list/sidebar-reveal-target'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'

export type BotsRevealRequest = {
  target: SidebarBotsRevealTarget
  nonce: number
  beginRename: boolean
  keepFolds?: boolean
}

export type BotsRevealContextValue = {
  request: BotsRevealRequest | null
  /** The bot's rows under it are final for this request: its chat read answered, or nothing lists there. */
  settle: (nonce: number) => void
  /** Called before `settle`: the last look waits for `opening`, a fold whose save may queue. */
  hold: (nonce: number, opening: Promise<unknown>) => void
}

const BotsRevealContext = createContext<BotsRevealContextValue>({
  request: null,
  settle: () => {},
  hold: () => {}
})

export const BotsRevealProvider = BotsRevealContext.Provider

/** The live request when it names this row, else null. */
export function useBotsRevealRequest(entryKey: string): BotsRevealRequest | null {
  const { request } = useContext(BotsRevealContext)
  return request?.target.entryKey === entryKey ? request : null
}

export function useBotsRevealHold(): BotsRevealContextValue['hold'] {
  return useContext(BotsRevealContext).hold
}

/** Tells the section this bot's rows are final once `settled` holds for the live request naming it. */
export function useBotsRevealSettle(entryKey: string, settled: boolean): void {
  const { request, settle } = useContext(BotsRevealContext)
  const nonce = request?.target.entryKey === entryKey ? request.nonce : null
  useEffect(() => {
    if (nonce !== null && settled) {
      settle(nonce)
    }
  }, [nonce, settled, settle])
}

/** Folded chat holding a reveal request's root worker line, matched by host-qualified identity. */
export function findFoldedRevealChatId(
  chats: readonly BotSidebarChatView<Worktree>[],
  revealWorker: SidebarBotsRevealTarget['worker']
): string | undefined {
  if (!revealWorker) {
    return undefined
  }
  const identity = revealWorker.ancestors[0]
    ? getWorktreeHostIdentity(revealWorker.ancestors[0])
    : revealWorker.identity
  return chats.find(
    (chatView) =>
      chatView.foldable &&
      !chatView.open &&
      chatView.lines.some((line) => getWorktreeHostIdentity(line) === identity)
  )?.chat.chatId
}

/** Chat + root/ancestor line ids a live reveal request holds open against older-chat folding. */
export function toRevealHeld(
  reveal: BotsRevealRequest | null
): { chatId?: string; lineIds: readonly string[] } | null {
  if (!reveal || reveal.target.hostDown) {
    return null
  }
  const worker = reveal.target.worker
  return {
    chatId: reveal.target.chatId,
    lineIds: worker ? [worker.id, ...worker.ancestors.map((line) => line.id)] : []
  }
}
