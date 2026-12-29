import { useState } from 'react'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { GitHubMergeQueueSetting } from './GitHubMergeQueueSetting'

function Interactive({ initial }: { initial: boolean }): React.JSX.Element {
  const [settings, setSettings] = useState({
    ...getDefaultSettings('/home/fixture'),
    showGitHubMergeQueue: initial
  })
  return (
    <div className="settings-view-shell p-5">
      <SettingsGroup title="Git">
        <GitHubMergeQueueSetting
          settings={settings}
          updateSettings={(updates) => setSettings((current) => ({ ...current, ...updates }))}
        />
      </SettingsGroup>
    </div>
  )
}

export const on = defineFixture({ width: 760, render: () => <Interactive initial /> })

export const off = defineFixture({ width: 760, render: () => <Interactive initial={false} /> })
