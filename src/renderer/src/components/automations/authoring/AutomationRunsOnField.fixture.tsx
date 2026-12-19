import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  AutomationRunsOn,
  RunsOnChoice
} from '../../../../../shared/automations/automation-runs-on'
import { AUTOMATION_EDITOR_PICKER_TRIGGER_CLASS } from './AutomationEditorDialog'
import { AutomationRunsOnField } from './AutomationRunsOnField'

const choices: RunsOnChoice[] = [
  { kind: 'here', on: null },
  { kind: 'host', on: 'build-vm-1', name: 'build-vm-1' },
  { kind: 'host', on: 'build-vm-2', name: 'build-vm-2' },
  { kind: 'servers', on: 'class=server' },
  { kind: 'pool', on: 'pool=k8s', name: 'k8s' },
  { kind: 'any', on: 'any' }
]

function Sidebar(props: { initial: AutomationRunsOn | null; disabledReason?: string }) {
  const [value, setValue] = useState(props.initial)
  return (
    <aside className="w-[360px] border-l border-border/50 bg-muted/20 px-5 py-5">
      <AutomationRunsOnField
        value={value}
        choices={choices}
        onChange={setValue}
        pickerTriggerClassName={AUTOMATION_EDITOR_PICKER_TRIGGER_CLASS}
        disabledReason={props.disabledReason}
      />
    </aside>
  )
}

export const here = defineFixture({ width: 360, render: () => <Sidebar initial={null} /> })

export const pool = defineFixture({
  width: 360,
  render: () => <Sidebar initial={{ on: 'pool=k8s', retries: 2 }} />
})

export const open = defineFixture({
  width: 360,
  render: () => <Sidebar initial={{ on: 'class=server' }} />,
  interact: async (frame) => {
    frame
      .querySelector<HTMLElement>('[aria-label="Runs on"]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})

export const chatRun = defineFixture({
  width: 360,
  render: () => (
    <Sidebar
      initial={null}
      disabledReason="Runs that continue a chat run on this computer, with that chat."
    />
  )
})
