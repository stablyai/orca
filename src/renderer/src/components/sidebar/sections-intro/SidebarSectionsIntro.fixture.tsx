import { applySidebarIntroUpdate } from '../../../../../shared/settings/sidebar-sections-intro'
import { FolderClosed, MessagesSquare } from 'lucide-react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { SidebarSectionsIntroHost } from './SidebarSectionsIntroHost'
import { SidebarSectionsIntroCard } from './SidebarSectionsIntroCard'

const noop = (): void => {}
const row = { checked: true, disabled: false, onChange: noop }
// Same keys as useSidebarSectionControls, so shots show the labels users see in their language.
function useRows() {
  const t = useTranslate()
  return [
    {
      ...row,
      id: 'projects',
      icon: FolderClosed,
      label: t('dashboard.sidebar.projects', 'Projects')
    },
    { ...row, id: 'bots', icon: BotFaceIcon, label: t('bots.section.title', 'Bots') },
    {
      ...row,
      id: 'threads',
      icon: MessagesSquare,
      label: t('threads.title', 'Threads'),
      badge: t('terminal.attentionDeprecated.badge', 'Experimental'),
      checked: false
    }
  ]
}

function Shot({ stage }: { stage: 'intro' | 'preview' }): React.JSX.Element {
  const rows = useRows()
  // A transform makes the frame the containing block, so the fixed card lands inside the shot.
  return (
    <div className="relative h-[430px] bg-background [transform:translateZ(0)]">
      <SidebarSectionsIntroCard
        stage={stage}
        rows={rows}
        onPreview={noop}
        onDismiss={noop}
        onKeep={noop}
        onGoBack={noop}
      />
    </div>
  )
}

export const intro = defineFixture({ width: 420, render: () => <Shot stage="intro" /> })
export const preview = defineFixture({ width: 420, render: () => <Shot stage="preview" /> })

function HostShot(): React.JSX.Element {
  const settings = useAppStoreKey('settings')
  return (
    <div className="relative h-[430px] bg-background [transform:translateZ(0)]">
      <pre data-settings="" className="p-3 text-xs text-muted-foreground">
        {JSON.stringify(
          {
            intro: settings?.sidebarSectionsIntro,
            projects: settings?.showProjectsSection,
            bots: settings?.showBotsSection,
            threads: settings?.showThreadsSection
          },
          null,
          1
        )}
      </pre>
      <SidebarSectionsIntroHost />
    </div>
  )
}

const hostStore = {
  activeView: 'terminal' as const,
  settings: {
    ...getDefaultSettings('/home/fixture'),
    botsEnabled: true,
    sidebarSectionsIntro: 'ready' as const
  }
}

function saveSettingsInMemory(): void {
  window.api.settings.set = async (patch) => {
    const current = useAppStore.getState().settings!
    applySidebarIntroUpdate(current, patch)
    const settings = { ...current, ...patch }
    useAppStore.setState({ settings })
    return settings
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 350))

const tryIt = () => translate('settings.sidebarSections.intro.preview', 'Try it')
const goBack = () => translate('appRail.intro.goBack', 'Go back')
const keepIt = () => translate('appRail.intro.keep', 'Keep it')

/** Presses a button by its translated text, or a section switch by its position. */
const hostAfter = (...presses: ((() => string) | number)[]) =>
  defineFixture({
    width: 420,
    store: hostStore,
    setup: saveSettingsInMemory,
    render: () => <HostShot />,
    interact: async (frame) => {
      await settle()
      for (const press of presses) {
        const target =
          typeof press === 'number'
            ? frame.querySelectorAll<HTMLElement>('[role=switch]')[press]
            : Array.from(frame.querySelectorAll('button')).find((button) =>
                button.textContent?.includes(press())
              )
        target?.click()
        await settle()
      }
    }
  })

export const hostPreviewThreadsOn = hostAfter(tryIt, 2, 1)
export const hostWentBack = hostAfter(tryIt, 2, goBack)
export const hostKept = hostAfter(tryIt, 2, keepIt)
