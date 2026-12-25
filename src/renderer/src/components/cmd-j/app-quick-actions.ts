import { RotateCw, School } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { showOnboardingFromRenderer } from '@/components/onboarding/show-onboarding-event'
import { translate } from '@/i18n/i18n'
import { restartOrcaFromUi } from '@/lib/app-restart/restart-orca-from-ui'
import type { CmdJQuickAction } from './quick-actions'

export function getAppQuickActions(): CmdJQuickAction[] {
  return [
    {
      id: 'restart-orca',
      kind: 'action',
      title: translate(
        'auto.components.sidebar.SidebarSettingsHelpMenu.ad3d3ed7f1',
        'Restart Orca'
      ),
      description: '',
      icon: RotateCw,
      verbKeywords: ['restart orca', 'restart'],
      isAvailable: () => ({ available: true }),
      run: async () => {
        restartOrcaFromUi(translate)
        return { status: 'ok' }
      }
    },
    {
      id: 'open-onboarding',
      kind: 'action',
      title: translate('auto.components.sidebar.SidebarSettingsHelpMenu.b7e4d2a19c', 'Onboarding'),
      description: '',
      icon: School,
      verbKeywords: ['onboarding', 'welcome', 'setup wizard'],
      isAvailable: () =>
        isWebClientLocation()
          ? { available: false, reason: 'client-action-unsupported' }
          : { available: true },
      run: async () => {
        if (isWebClientLocation()) {
          return { status: 'unavailable', reason: 'client-action-unsupported' }
        }
        await showOnboardingFromRenderer()
        return { status: 'ok' }
      }
    }
  ]
}
