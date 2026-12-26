import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { WorktreeFolderNameSetting } from './WorktreeFolderNameSetting'

function Demo({ initialPattern }: { initialPattern: string }) {
  const baseSettings = useAppStoreKey('settings')!
  const [pattern, setPattern] = useState(initialPattern)
  return (
    <div className="settings-view-shell p-4">
      <SettingsGroup title="Folder">
        <WorktreeFolderNameSetting
          hostScope={LOCAL_SETTINGS_HOST_SCOPE}
          settings={{ ...baseSettings, worktreeFolderNamePattern: pattern }}
          updateSettings={(updates) => {
            if (updates.worktreeFolderNamePattern !== undefined) {
              setPattern(updates.worktreeFolderNamePattern)
            }
          }}
        />
      </SettingsGroup>
    </div>
  )
}

export const defaultPattern = defineFixture({
  width: 560,
  render: () => <Demo initialPattern="{name}{salt}" />
})

export const repoPrefix = defineFixture({
  width: 560,
  render: () => <Demo initialPattern="{repo}-{name}{salt}" />
})

export const unknownPlaceholder = defineFixture({
  width: 560,
  render: () => <Demo initialPattern="{repo}-{name}" />,
  interact: async (frame) => {
    const input = frame.querySelector<HTMLInputElement>('input')
    if (!input) {
      return
    }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      '{branch}-{name}'
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
})
