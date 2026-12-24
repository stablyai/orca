import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useState } from 'react'
import { ExperimentalPane } from './ExperimentalPane'
import { MacTerminalHostIdentitySetting } from './MacTerminalHostIdentitySetting'
import { getOptInOnlyExperimentVisibility } from './experimental-search'

function Pane({ settings }: { settings: GlobalSettings }): React.JSX.Element {
  return (
    <ExperimentalPane
      settings={settings}
      updateSettings={() => {}}
      optInOnlyExperimentRows={getOptInOnlyExperimentVisibility(settings)}
    />
  )
}

const settings = {
  ...getDefaultSettings('/home/test'),
  experimentalOrchestrationPanel: true
}

export const orchestrationPanelSuspended = defineFixture({
  width: 760,
  store: { settings },
  render: () => <Pane settings={settings} />
})

const newUserSettings = getDefaultSettings('/home/test')

/** A new user: Agent Dashboard is not offered. */
export const newUserHidesOptInOnlyExperiments = defineFixture({
  width: 760,
  store: { settings: newUserSettings },
  render: () => <Pane settings={newUserSettings} />
})

const optedInSettings = {
  ...getDefaultSettings('/home/test'),
  experimentalAgentDashboardPopout: true
}

/** A user who already turned Agent Dashboard on keeps its row. */
export const optedInKeepsOptInOnlyExperiments = defineFixture({
  width: 760,
  store: { settings: optedInSettings },
  render: () => <Pane settings={optedInSettings} />
})

const optedOutAfterEnablingSettings = {
  ...getDefaultSettings('/home/test'),
  experimentalAgentDashboardPopout: false,
  experimentalAgentDashboardEverEnabled: true
}

/** Opted out after enabling: the Agent Dashboard row stays findable. */
export const optedOutAfterEnablingKeepsOptInOnlyExperiments = defineFixture({
  width: 760,
  store: { settings: optedOutAfterEnablingSettings },
  render: () => <Pane settings={optedOutAfterEnablingSettings} />
})

const railOffSettings = {
  ...getDefaultSettings('/home/test'),
  experimentalAppRail: false,
  experimentalActivityCenter: false
}

/** Toggling Activity Center on while App rail is off asks to turn on App rail too. */
export const activityCenterAppRailConfirm = defineFixture({
  width: 760,
  store: { settings: railOffSettings },
  render: () => <Pane settings={railOffSettings} />,
  interact: () => {
    document
      .querySelector<HTMLButtonElement>('#experimental-activity-center [role="switch"]')
      ?.click()
  }
})

function MacTerminalHostIdentity(): React.JSX.Element {
  const [current, setCurrent] = useState(newUserSettings)
  return (
    <MacTerminalHostIdentitySetting
      settings={current}
      updateSettings={(updates) => setCurrent((previous) => ({ ...previous, ...updates }))}
    />
  )
}

export const macTerminalHostIdentityOff = defineFixture({
  width: 760,
  render: () => <MacTerminalHostIdentity />
})

/** Turned on, but the running terminal service still has the old behaviour. */
export const macTerminalHostIdentityNeedsRestart = defineFixture({
  width: 760,
  render: () => <MacTerminalHostIdentity />,
  interact: () => {
    document.querySelector<HTMLButtonElement>('[role="switch"]')?.click()
  }
})
