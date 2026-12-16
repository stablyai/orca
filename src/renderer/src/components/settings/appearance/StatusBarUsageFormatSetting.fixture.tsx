import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { StatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import { StatusBarUsageFormatSetting } from './StatusBarUsageFormatSetting'

function settingFixture(format: StatusBarUsageFormat) {
  return defineFixture({
    width: 640,
    render: () => (
      <div className="bg-background p-4">
        <StatusBarUsageFormatSetting format={format} onChange={() => {}} />
      </div>
    )
  })
}

export const empty = settingFixture({ template: '' })
export const withAccounts = settingFixture({
  template: '',
  claudeAccounts: '| {account}[ 5h {5h}][ 7d {7d}]'
})
export const withTemplateAndAccounts = settingFixture({
  template: '{provider}[ 5h {5h}][ 7d {7d}]',
  claudeAccounts: '| {account}[ 5h {5h}][ 7d {7d}]'
})
