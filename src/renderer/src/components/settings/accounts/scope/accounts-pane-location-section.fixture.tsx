import { useEffect, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderAccountsLocationSection } from './accounts-pane-location-section'

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'

function locationModel(runtime: 'host' | 'wsl'): AccountsPaneSectionModel {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture model with only the location-control fields the section reads.
  return {
    accountRuntime: {
      runtime,
      label: 'Windows',
      wslDistro: runtime === 'wsl' ? 'Ubuntu' : null
    },
    updateSettingsOrThrow: async () => {},
    wslAvailable: true,
    wslCapabilitiesLoading: false,
    wslDistros: ['Ubuntu'],
    wslSupportedPlatform: true
  } as unknown as AccountsPaneSectionModel
}

function WindowsUaLocationFixture({
  runtime
}: {
  runtime: 'host' | 'wsl'
}): React.JSX.Element | null {
  const [applied, setApplied] = useState(false)

  useEffect(() => {
    const previousDescriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: WINDOWS_UA
    })
    setApplied(true)
    return () => {
      if (previousDescriptor) {
        Object.defineProperty(navigator, 'userAgent', previousDescriptor)
      } else {
        Reflect.deleteProperty(navigator, 'userAgent')
      }
    }
  }, [])

  return applied ? renderAccountsLocationSection(locationModel(runtime)) : null
}

export const windowsHost = defineFixture({
  width: 720,
  render: () => <WindowsUaLocationFixture runtime="host" />
})

export const windowsWsl = defineFixture({
  width: 720,
  render: () => <WindowsUaLocationFixture runtime="wsl" />
})
