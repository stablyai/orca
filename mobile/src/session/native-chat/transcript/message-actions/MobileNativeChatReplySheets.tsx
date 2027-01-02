import { createContext, useState, type ReactNode } from 'react'

/** The drawn replies' actions sheets by message id, for the selection bar's ⋯. */
type MobileNativeChatReplySheets = {
  /** Returns its removal. */
  register: (messageId: string, open: () => void) => () => void
  open: (messageId: string) => void
}

/** Present only in a chat that draws the selection bar; elsewhere a long press keeps opening the sheet. */
export const MobileNativeChatReplySheetsContext = createContext<MobileNativeChatReplySheets | null>(
  null
)

function createMobileNativeChatReplySheets(): MobileNativeChatReplySheets {
  const sheets = new Map<string, () => void>()
  return {
    register: (messageId, open) => {
      sheets.set(messageId, open)
      return () => {
        // A remounted row for the same reply may have registered since.
        if (sheets.get(messageId) === open) {
          sheets.delete(messageId)
        }
      }
    },
    open: (messageId) => sheets.get(messageId)?.()
  }
}

/** Around a chat that draws the selection bar. */
export function MobileNativeChatReplySheetsProvider({
  children
}: {
  children: ReactNode
}): React.JSX.Element {
  const [sheets] = useState(createMobileNativeChatReplySheets)
  return (
    <MobileNativeChatReplySheetsContext value={sheets}>
      {children}
    </MobileNativeChatReplySheetsContext>
  )
}
