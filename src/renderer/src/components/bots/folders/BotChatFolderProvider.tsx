import { createContext, Suspense, useMemo, useState } from 'react'
import type { FolderAction, FolderMoves } from './BotFolderMenu'
import { FolderDialog } from './BotFolderProvider'
import { moveBotChats } from './bot-chat-folders'
import type { FolderLayout } from './bot-sidebar-folders'

/** Null outside the Bots sidebar, where chat rows offer no folders. */
export const BotChatFolderMenuContext = createContext<FolderMoves | null>(null)

const NONE: readonly never[] = []

/** Lets the chat rows and folders inside change one bot's chat folders. */
export function BotChatFolderProvider({
  storageKey,
  layout,
  children
}: {
  storageKey: string
  layout: FolderLayout
  children: React.ReactNode
}): React.JSX.Element {
  const [action, setAction] = useState<FolderAction | null>(null)
  const menu = useMemo(
    (): FolderMoves => ({
      layout,
      edit: setAction,
      move: (chatIds, id) => moveBotChats(storageKey, chatIds, id)
    }),
    [layout, storageKey]
  )
  const close = (): void => setAction(null)
  return (
    <BotChatFolderMenuContext value={menu}>
      {children}
      {action && (
        <Suspense fallback={null}>
          <FolderDialog
            action={action}
            layout={layout}
            entries={NONE}
            order={NONE}
            storageKey={storageKey}
            onClose={close}
            onSaved={close}
          />
        </Suspense>
      )}
    </BotChatFolderMenuContext>
  )
}
