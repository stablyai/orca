import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { TerminalAdvancedSection } from './TerminalAdvancedSection'

function section(terminalWordSeparator: string): React.JSX.Element {
  return (
    <TerminalAdvancedSection
      hostScope={LOCAL_SETTINGS_HOST_SCOPE}
      settings={{ ...getDefaultSettings('/home/fixture'), terminalWordSeparator }}
      updateSettings={() => {}}
      scrollbackMode="preset"
      setScrollbackMode={() => {}}
      searchQuery="Word separators"
      showWindowsPowerShellImplementation={false}
      isMac
    />
  )
}

/** A stored tab renders as a visible \t instead of hiding in the field. */
export const wordSeparatorWithTab = defineFixture({
  width: 720,
  render: () => section(' ()[]{}\',"`\t')
})

/** A pre-fix corrupted value (literal backslash + t) is visible as \\t, not silent. */
export const wordSeparatorCorrupted = defineFixture({
  width: 720,
  render: () => section(' ()[]{},\'"-\\t')
})
