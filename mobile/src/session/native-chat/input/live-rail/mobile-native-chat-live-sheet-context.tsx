import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'

export type MobileNativeChatLiveSheet = { open: boolean; setOpen: (open: boolean) => void }

/** The Running sheet's open state, held above both the rail and the transcript so a background
 *  task's row in the chat opens the same sheet its pill does. */
export const MobileNativeChatLiveSheetContext = createContext<MobileNativeChatLiveSheet | null>(
  null
)

export function MobileNativeChatLiveSheetProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const sheet = useMemo(() => ({ open, setOpen }), [open])
  return (
    <MobileNativeChatLiveSheetContext.Provider value={sheet}>
      {children}
    </MobileNativeChatLiveSheetContext.Provider>
  )
}

/** Opens the Running sheet, or null outside a chat that draws the rail. */
export function useMobileNativeChatOpenLiveSheet(): (() => void) | null {
  const sheet = useContext(MobileNativeChatLiveSheetContext)
  return useMemo(() => (sheet ? () => sheet.setOpen(true) : null), [sheet])
}
