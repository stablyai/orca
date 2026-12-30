import { defineFixture } from '@/component-fixtures/component-fixture'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { CustomTerminalAgentsPanel } from './CustomTerminalAgentsPanel'

const noopAsync = async (): Promise<void> => {}

function PanelShell({
  empty = false,
  supported = true
}: {
  empty?: boolean
  supported?: boolean
}): React.JSX.Element {
  return (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <SettingsGroup>
        <CustomTerminalAgentsPanel
          agents={
            empty
              ? []
              : [
                  {
                    id: 'custom-terminal:alpha',
                    label: 'Team Wrapper',
                    command: '/opt/bin/my-agent',
                    args: '--profile work',
                    promptInjectionMode: 'flag-prompt-interactive',
                    envNames: ['APP_PROFILE']
                  },
                  {
                    id: 'custom-terminal:beta',
                    label: 'Local Runner',
                    command: 'my-runner',
                    promptInjectionMode: 'argv',
                    envNames: []
                  }
                ]
          }
          capabilitySupported={supported}
          onSave={noopAsync}
          onRemove={noopAsync}
        />
      </SettingsGroup>
    </div>
  )
}

export const filled = defineFixture({
  width: 860,
  render: () => <PanelShell />
})

export const empty = defineFixture({
  width: 860,
  render: () => <PanelShell empty />
})

export const addDialog = defineFixture({
  width: 1100,
  render: () => <PanelShell />,
  interact: async () => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Add custom agent'
    )
    button?.click()
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 200)
    await promise
  }
})
