import { createContext, useState } from 'react'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'

// Keep the choice across menu dismissals without persisting it as a footer preference.
export function useUsageMenuView() {
  const [mode, setMode] = useState<StatusBarUsageMode>('verbose')
  return { mode, setMode }
}

export const UsageMenuViewContext = createContext<ReturnType<typeof useUsageMenuView> | null>(null)
