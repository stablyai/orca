import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { SettingsFileStatus } from '../../../../../shared/settings/settings-file/settings-file-types'
import { SettingsFileSettingView } from './SettingsFileSetting'

const OK: SettingsFileStatus = {
  path: '/home/ada/.orca/settings.json',
  displayPath: '~/.orca/settings.json',
  state: 'ok',
  pendingCount: 0,
  ignoredKeys: [],
  invalidKeys: []
}

function fixture(status: Partial<SettingsFileStatus>, width = 680) {
  return defineFixture({
    width,
    render: () => (
      <div className="settings-view-shell p-4">
        <SettingsFileSettingView status={{ ...OK, ...status }} onEdit={() => {}} />
      </div>
    )
  })
}

export const normal = fixture({})

export const unreadable = fixture({
  state: 'unreadable',
  mistake: { line: 4 },
  pendingCount: 1
})

export const readOnly = fixture({
  writeError: 'EROFS: read-only file system, open settings.json',
  pendingCount: 2
})

export const unusedKeys = fixture(
  { invalidKeys: ['terminal.fontSize'], ignoredKeys: ['workspaceDir', 'agentDefaultEnv'] },
  420
)
