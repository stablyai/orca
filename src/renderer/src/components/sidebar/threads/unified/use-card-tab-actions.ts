import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'

const loadCardTabCommands = () => import('./card-tab-commands')

/** Opens or closes a tab from the sidebar; its code loads on first use. */
export function useCardTabActions(hostId: ExecutionHostId | undefined) {
  const t = useTranslate()
  return {
    open: async (tab: Tab): Promise<void> => {
      const { openCardTab } = await loadCardTabCommands()
      if (!openCardTab(tab, hostId)) {
        toast.error(
          t('auto.components.tab.bar.TabBarCreateEntry.4f0d9a71c2', 'Tab no longer exists')
        )
      }
    },
    close: async (tab: Tab): Promise<void> => {
      const { closeCardTab } = await loadCardTabCommands()
      closeCardTab(tab, hostId)
    }
  }
}
