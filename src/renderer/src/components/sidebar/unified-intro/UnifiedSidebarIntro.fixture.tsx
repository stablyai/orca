import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { applySidebarIntroUpdate } from '#shared/settings/sidebar-sections-intro'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useCornerCards } from '@/lib/notifications/corner-card-turns'
import { NotificationCardStack } from '../../notifications/NotificationCardStack'
import { SidebarSectionsIntroHost } from '../sections-intro/SidebarSectionsIntroHost'
import { useLauncherIntro } from './launcher-intro'
import SidebarWorkspaceOptionsMenu from '../worktree-list/controls/SidebarWorkspaceOptionsMenu'
import { UnifiedSidebarIntroHost } from './UnifiedSidebarIntroHost'

/** Both hosts, as in the app, over the settings they decide from. */
function HostShot(): React.JSX.Element {
  const settings = useAppStoreKey('settings')
  return (
    <div className="relative h-[460px] bg-background [transform:translateZ(0)]">
      <pre
        data-settings=""
        className="p-3 text-xs whitespace-pre-wrap break-all text-muted-foreground"
      >
        {JSON.stringify({
          on: settings?.experimentalUnifiedSidebar,
          view: settings?.unifiedSidebarView,
          intro: settings?.unifiedSidebarIntro,
          sections: settings?.sidebarSectionsIntro
        })}
      </pre>
      {settings?.experimentalUnifiedSidebar ? (
        <div className="flex justify-end pr-4">
          <SidebarWorkspaceOptionsMenu />
        </div>
      ) : null}
      <SidebarSectionsIntroHost />
      <NotificationCardStack>
        <UnifiedSidebarIntroHost />
      </NotificationCardStack>
    </div>
  )
}

function saveSettingsInMemory(failOnce: boolean): void {
  useLauncherIntro.setState(useLauncherIntro.getInitialState())
  // Skips the break a promotion waits for.
  useCornerCards.setState({
    current: 'unified-sidebar-intro',
    waiting: new Set(['unified-sidebar-intro']),
    orcaUpdateShowing: false
  })
  window.api.settings.set = async (patch) => {
    if (failOnce && patch.unifiedSidebarView?.workspaces === false) {
      failOnce = false
      throw new Error('Settings unavailable')
    }
    const current = useAppStore.getState().settings!
    applySidebarIntroUpdate(current, patch)
    const settings = { ...current, ...patch }
    useAppStore.setState({ settings })
    return settings
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 350))

const host = (saved: Partial<GlobalSettings>, presses: string[] = [], failOnce = false) =>
  defineFixture({
    width: 420,
    store: {
      activeView: 'terminal' as const,
      settings: { ...getDefaultSettings('/home/fixture'), botsEnabled: true, ...saved }
    },
    setup: () => saveSettingsInMemory(failOnce),
    render: () => <HostShot />,
    interact: async (frame) => {
      await settle()
      for (const press of presses) {
        Array.from(
          (press === 'Show threads' ? frame.ownerDocument : frame).querySelectorAll('button')
        )
          .find((button) => button.textContent?.includes(press))
          ?.click()
        await settle()
      }
    }
  })

const NEVER_SEEN = { sidebarSectionsIntro: 'ready' } as const
const SEEN = { sidebarSectionsIntro: 'dismissed' } as const

export const neverSeenSections = host(NEVER_SEEN)
export const seenSections = host(SEEN)
export const newProfile = host({ sidebarSectionsIntro: 'new' })
export const turnedOffBefore = host({ ...NEVER_SEEN, experimentalUnifiedSidebar: false })
export const notNow = host(NEVER_SEEN, ['Not now'])
export const triedIt = host(NEVER_SEEN, ['Try it'])
export const showedThreads = host({ ...NEVER_SEEN, showProjectsSection: false }, [
  'Try it',
  'Show threads'
])
export const failedSwitch = host(NEVER_SEEN, ['Try it', 'Show threads'], true)
export const retriedSwitch = host(NEVER_SEEN, ['Try it', 'Show threads', 'Show threads'], true)
