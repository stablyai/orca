import { Columns3 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { CmdJQuickAction } from './quick-actions'

export const QUIBO_FACTORY_LAYOUT_ACTION_ID = 'quibo-factory-layout'

const SESSIONS_PANEL_WIDTH = 280
const DIFF_PANEL_WIDTH = 360

/** Sessions and tickets on the left, the active agent in the center, the diff on the right. */
function applyQuiboFactoryLayout(): void {
  returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
  appStoreActions.setSidebarBody('workspaces')
  appStoreActions.setSidebarWidth(SESSIONS_PANEL_WIDTH)
  appStoreActions.setSidebarOpen(true)
  appStoreActions.setRightSidebarTab('source-control')
  appStoreActions.setRightSidebarWidth(DIFF_PANEL_WIDTH)
  appStoreActions.setRightSidebarOpen(true)
}

export function getQuiboFactoryLayoutQuickAction(): CmdJQuickAction {
  return {
    id: QUIBO_FACTORY_LAYOUT_ACTION_ID,
    kind: 'action',
    title: translate('quibo.factoryLayout.paletteTitle', 'Quibo Factory Layout'),
    description: translate(
      'quibo.factoryLayout.paletteDescription',
      'Show workspaces on the left, the active agent in the center, and Source Control on the right.'
    ),
    icon: Columns3,
    verbKeywords: [
      translate('quibo.factoryLayout.verbs.quiboFactory', 'quibo factory'),
      translate('quibo.factoryLayout.verbs.factoryLayout', 'factory layout'),
      translate('quibo.factoryLayout.verbs.threePanel', 'three panel layout')
    ],
    isAvailable: (ctx) =>
      ctx.activeWorktreeId
        ? { available: true }
        : { available: false, reason: 'no-active-workspace' },
    run: async (ctx) => {
      if (!ctx.activeWorktreeId) {
        return { status: 'unavailable', reason: 'no-active-workspace' }
      }
      applyQuiboFactoryLayout()
      return { status: 'ok' }
    }
  }
}
