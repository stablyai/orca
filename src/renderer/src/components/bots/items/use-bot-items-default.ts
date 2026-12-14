import { useState } from 'react'
import { useAppStore } from '@/store'
import { botItemWalkNeedsClosedPages } from './use-bot-item-walk'

// Take the first loaded setting for this visit. A change from another window must
// not replace the list under an open item or take away its Closed page loader.
export function useBotItemsDefault(botKey: string): boolean {
  const saved = useAppStore((s) => (s.settings ? s.settings.botItemsNeedsYouOnly !== false : null))
  const [initial, setInitial] = useState(() =>
    botItemWalkNeedsClosedPages(botKey) ? false : saved
  )
  if (initial === null && saved !== null) {
    setInitial(saved)
  }
  return initial ?? true
}
