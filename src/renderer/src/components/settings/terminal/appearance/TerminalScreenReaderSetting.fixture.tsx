import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { TerminalRenderingSection } from './TerminalRenderingSection'

function RenderingSettingsStory() {
  const [settings, setSettings] = useState(() => getDefaultSettings('/home/fixture'))
  return (
    <TerminalRenderingSection
      settings={settings}
      updateSettings={(updates) => setSettings((current) => ({ ...current, ...updates }))}
    />
  )
}

export const screenReaderSupport = defineFixture({
  width: 720,
  render: () => <RenderingSettingsStory />
})
