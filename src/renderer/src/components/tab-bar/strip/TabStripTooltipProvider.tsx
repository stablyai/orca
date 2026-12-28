import {
  createContext,
  useContext,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction
} from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'

export const TAB_TOOLTIP_DELAY_MS = 600

const TabPreviewContext = createContext<
  [string | null, Dispatch<SetStateAction<string | null>>] | null
>(null)

export function useTabPreviewSelection() {
  const selection = useContext(TabPreviewContext)
  if (!selection) {
    throw new Error('Tab previews need a TabStripTooltipProvider')
  }
  return selection
}

export function TabStripTooltipProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const selection = useState<string | null>(null)
  return (
    <TabPreviewContext value={selection}>
      <TooltipProvider delayDuration={TAB_TOOLTIP_DELAY_MS}>{children}</TooltipProvider>
    </TabPreviewContext>
  )
}
