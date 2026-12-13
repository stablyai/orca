// New bot's Computer list with Orca Cloud as its own placement, and the dialog body once picked.
import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { BotComputerPicker } from '../bots/BotComputerPicker'
import type { BotCreateHost, BotCreateHostChoice } from '../bots/bot-create-hosts'
import type { CloudBotPlacement } from './cloud-bot-placement'

const HOSTS: BotCreateHost[] = [
  { hostId: LOCAL_EXECUTION_HOST_ID, label: 'Local Mac', platform: 'darwin' },
  { hostId: 'runtime:g16', label: 'g16', environmentId: 'g16', platform: 'win32', windows: true }
]

const choice: BotCreateHostChoice = {
  hosts: HOSTS,
  host: HOSTS[0],
  setHostId: () => {},
  otherAccount: null,
  otherAccountOf: () => null,
  setListing: () => {},
  wslSetup: {
    state: { phase: 'idle' },
    start: () => {},
    retry: () => {},
    cancel: () => {},
    finish: () => {}
  },
  busy: false,
  defaultUnavailable: null,
  reset: () => {}
}

function Picker({
  selected,
  gap
}: {
  selected: boolean
  gap?: 'sign-in' | 'not-on'
}): React.JSX.Element {
  const [picked, setPicked] = useState(selected)
  const unplaceable = { offered: false, selected: false, setSelected: () => {} }
  const cloud: CloudBotPlacement =
    gap === 'sign-in'
      ? { ...unplaceable, signIn: () => {} }
      : gap === 'not-on'
        ? {
            ...unplaceable,
            notOn: true,
            unavailableReason: 'Cloud bots aren’t turned on for this team yet'
          }
        : { offered: true, selected: picked, setSelected: setPicked }
  return (
    <div className="h-[260px] p-2">
      <BotComputerPicker hostChoice={choice} cloud={cloud} />
    </div>
  )
}

const open = async (): Promise<void> => {
  document.querySelector<HTMLElement>('[role="combobox"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 300))
}

/** Orca Cloud sits right under this computer, as in Run on. */
export const listOpen = defineFixture({
  width: 360,
  render: () => <Picker selected={false} />,
  interact: open
})

export const cloudPicked = defineFixture({
  width: 360,
  render: () => <Picker selected />
})

/** Signed out: Run on's own Orca Cloud sign-in row. */
export const signedOutListOpen = defineFixture({
  width: 360,
  render: () => <Picker selected={false} gap="sign-in" />,
  interact: open
})

/** Signed in without cloud.bots: shown, disabled, saying why. */
export const notOnListOpen = defineFixture({
  width: 360,
  render: () => <Picker selected={false} gap="not-on" />,
  interact: open
})
