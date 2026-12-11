import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  AppLaunchAtLoginState,
  AppLaunchAtLoginUpdate
} from '../../../../../shared/app-lifecycle/launch/launch-at-login-types'
import { GeneralStartupSettingsSection } from './GeneralStartupSettingsSection'

function configureFixtureLaunchAtLogin(options: {
  initial?: AppLaunchAtLoginState
  loadError?: boolean
  saveError?: boolean
  platform?: NodeJS.Platform
}): void {
  let state: AppLaunchAtLoginState = options.initial ?? {
    supported: true,
    canModify: true,
    unavailableReason: null,
    openAtLogin: false,
    startMinimized: false
  }
  const basePlatform = window.api.platform.get()
  Object.assign(window.api.platform, {
    get: () => ({
      ...basePlatform,
      platform: options.platform ?? 'linux'
    })
  })
  Object.assign(window.api.app, {
    getLaunchAtLogin: () =>
      options.loadError ? Promise.reject(new Error('IPC read failed')) : Promise.resolve(state),
    setLaunchAtLogin: (update: AppLaunchAtLoginUpdate) => {
      if (options.saveError) {
        return Promise.reject(new Error('OS write failed'))
      }
      state = {
        ...state,
        openAtLogin: update.openAtLogin,
        startMinimized: update.openAtLogin && update.startMinimized
      }
      return Promise.resolve(state)
    }
  })
}

function StartupFixtureShell(): React.JSX.Element {
  return (
    <div className="settings-view-shell bg-background p-4">
      <GeneralStartupSettingsSection />
    </div>
  )
}

export const enabledDesktop = defineFixture({
  width: 680,
  setup: () =>
    configureFixtureLaunchAtLogin({
      platform: 'darwin',
      initial: {
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: true,
        startMinimized: true
      }
    }),
  render: () => <StartupFixtureShell />
})

export const disabledDesktop = defineFixture({
  width: 680,
  setup: () =>
    configureFixtureLaunchAtLogin({
      platform: 'win32',
      initial: {
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      }
    }),
  render: () => <StartupFixtureShell />
})

export const unpackagedDev = defineFixture({
  width: 680,
  setup: () =>
    configureFixtureLaunchAtLogin({
      platform: 'linux',
      initial: {
        supported: true,
        canModify: false,
        unavailableReason: 'unpackaged',
        openAtLogin: false,
        startMinimized: false
      }
    }),
  render: () => <StartupFixtureShell />
})

export const loadError = defineFixture({
  width: 680,
  setup: () => configureFixtureLaunchAtLogin({ platform: 'linux', loadError: true }),
  render: () => <StartupFixtureShell />
})

export const saveError = defineFixture({
  width: 680,
  setup: () =>
    configureFixtureLaunchAtLogin({
      platform: 'linux',
      saveError: true,
      initial: {
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      }
    }),
  render: () => <StartupFixtureShell />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    frame.querySelector<HTMLButtonElement>('button[role="switch"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
})
