import { applySidebarIntroUpdate } from '../../../../../shared/settings/sidebar-sections-intro'
import { Bot, FolderClosed, MessagesSquare } from 'lucide-react'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SidebarSectionsIntroHost } from './SidebarSectionsIntroHost'
import { SidebarSectionsIntroCard } from './SidebarSectionsIntroCard'

const noop = (): void => {}
const row = { checked: true, disabled: false, onChange: noop }
const rows = [
  { ...row, id: 'projects', icon: FolderClosed, label: 'Projects' },
  { ...row, id: 'bots', icon: Bot, label: 'Bots' },
  {
    ...row,
    id: 'threads',
    icon: MessagesSquare,
    label: 'Threads',
    checked: false
  }
]

function Shot({ stage }: { stage: 'intro' | 'preview' }): React.JSX.Element {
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

async function press(frame: HTMLElement, label: string): Promise<void> {
  Array.from(frame.querySelectorAll('button'))
    .find((button) => button.textContent?.includes(label))
    ?.click()
  await settle()
}

async function flip(frame: HTMLElement, index: number): Promise<void> {
  frame.querySelectorAll<HTMLElement>('[role=switch]')[index]?.click()
  await settle()
}

const host = {
  width: 420,
  store: hostStore,
  setup: saveSettingsInMemory,
  render: () => <HostShot />
}

export const hostPreviewThreadsOn = defineFixture({
  ...host,
  interact: async (frame) => {
    await settle()
    await press(frame, 'Try it')
    await flip(frame, 2)
    await flip(frame, 1)
  }
})

export const hostWentBack = defineFixture({
  ...host,
  interact: async (frame) => {
    await settle()
    await press(frame, 'Try it')
    await flip(frame, 2)
    await press(frame, 'Go back')
  }
})

export const hostKept = defineFixture({
  ...host,
  interact: async (frame) => {
    await settle()
    await press(frame, 'Try it')
    await flip(frame, 2)
    await press(frame, 'Keep it')
  }
})
