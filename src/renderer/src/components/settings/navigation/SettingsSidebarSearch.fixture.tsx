import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsSearchField } from './SettingsSidebarSearch'

function SearchField(): React.JSX.Element {
  return (
    <div className="bg-worktree-sidebar">
      <SettingsSearchField
        searchAutoFocus
        query=""
        listboxId="settings-search-results"
        expanded={false}
        activeOptionId={undefined}
        onQueryChange={() => {}}
        onKeyDown={() => {}}
      />
    </div>
  )
}

// Settings opens with this field autofocused when no section is targeted.
export const justOpened = defineFixture({ width: 280, render: () => <SearchField /> })

export const justOpenedNarrow = defineFixture({ width: 200, render: () => <SearchField /> })

// Focus leaves the field and comes back, as Shift+Tab would bring it.
export const keyboardRefocus = defineFixture({
  width: 280,
  render: () => <SearchField />,
  interact: async (frame) => {
    const input = frame.querySelector<HTMLInputElement>('input')
    input?.blur()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const options: FocusOptions & { focusVisible: boolean } = { focusVisible: true }
    input?.focus(options)
  }
})
