import { setRendererUiLanguage } from '@/i18n/i18n'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { AgentLaunchPickerMenu } from './AgentLaunchPickerMenu'
import { qwenWorkPickerEntries } from './agent-launch-picker-qwenwork-fixture-entries'

const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 200))
const click = (selector: string): void => {
  document.querySelector<HTMLElement>(selector)?.click()
}

function QwenWorkMenu(): React.JSX.Element {
  const version = useUiLanguageRevision()
  const entries = qwenWorkPickerEntries()
  return (
    <div className="min-h-[520px] bg-background p-4">
      <AgentLaunchPickerMenu
        key={version}
        model={{
          state: 'settled',
          rows: entries.flatMap((row) => row.rows),
          detection: {
            detectedIds: entries.map((row) => row.agent),
            isLoading: false,
            isRefreshing: false,
            detectionFailed: false,
            needsServerUpdate: false,
            refresh: async () => entries.map((row) => row.agent)
          }
        }}
        entries={entries}
        hideSearch
        runLaunch={() => true}
      />
    </div>
  )
}

export const qwenWorkChat = defineFixture({
  width: 760,
  render: () => <QwenWorkMenu />,
  interact: async () => {
    await setRendererUiLanguage('zh')
    await settle()
    click('[aria-label="配置 千问办公"]')
    await settle()
  }
})
