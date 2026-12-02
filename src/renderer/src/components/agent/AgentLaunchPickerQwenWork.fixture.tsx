import { setRendererUiLanguage } from '@/i18n/i18n'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { AgentLaunchPickerMenu } from './AgentLaunchPickerMenu'
import { buildNewTabAgentMenuRows } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { agentPickerEntriesFromRows } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'

const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 200))
const click = (selector: string): void => {
  document.querySelector<HTMLElement>(selector)?.click()
}

function QwenWorkMenu(): React.JSX.Element {
  const version = useUiLanguageRevision()
  const rows = buildNewTabAgentMenuRows({
    settings: null,
    detectedOnHost: [],
    chatAgents: ['qwenwork'],
    hostChatAnswer: (agent) => (agent === 'qwenwork' ? 'yes' : 'not-on-host'),
    chatProgram: (agent) => (agent === 'qwenwork' ? 'available' : 'missing')
  })
  const entries = agentPickerEntriesFromRows(
    rows,
    [],
    () => ({ terminal: {}, structured: {} }),
    getAgentLabel,
    null
  )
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
