import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { PairedServerAgentAccessSwitch } from './PairedServerAgentAccessSwitch'

const ignore = (): void => {}

export const settingsOff = defineFixture({
  width: 720,
  render: () => (
    <PairedServerAgentAccessSwitch
      variant="settings"
      serverName="dev-linux"
      checked={false}
      onCheckedChange={ignore}
    />
  )
})

export const settingsOn = defineFixture({
  width: 720,
  render: () => (
    <PairedServerAgentAccessSwitch
      variant="settings"
      serverName="dev-linux"
      checked
      onCheckedChange={ignore}
    />
  )
})

export const settingsUnsupported = defineFixture({
  width: 720,
  render: () => (
    <PairedServerAgentAccessSwitch
      variant="settings"
      serverName="old-box"
      checked={false}
      unsupported
      onCheckedChange={ignore}
    />
  )
})

// Allowed before the server's Orca stopped reporting support: shown on, and can still be turned off.
export const settingsUnsupportedSaved = defineFixture({
  width: 720,
  render: () => (
    <PairedServerAgentAccessSwitch
      variant="settings"
      serverName="old-box"
      checked
      unsupported
      onCheckedChange={ignore}
    />
  )
})

export const pairing = defineFixture({
  width: 520,
  render: () => (
    <PairedServerAgentAccessSwitch
      variant="pairing"
      serverName="dev-linux"
      checked={false}
      onCheckedChange={ignore}
    />
  )
})
