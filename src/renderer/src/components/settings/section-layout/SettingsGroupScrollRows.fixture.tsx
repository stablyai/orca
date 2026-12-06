import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Button } from '../../ui/button'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SettingsGroup, SettingsGroupScrollRows } from './SettingsGroup'

// Invented agent names; the rows copy the Chat UI launch-mode and permission row shapes.
const AGENTS = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Ginkgo', 'Hazel', 'Ivy']

function LaunchModeRow({
  label,
  pendingInstall = false
}: {
  label: string
  pendingInstall?: boolean
}): React.JSX.Element {
  const [value, setValue] = useState<'chat' | 'cli'>('chat')
  return (
    <div
      data-settings-row=""
      className={
        pendingInstall
          ? 'flex flex-wrap items-center justify-between gap-4 gap-y-2 py-3'
          : 'flex items-center justify-between gap-4 py-3'
      }
    >
      <div className={pendingInstall ? 'min-w-0 grow basis-40' : 'min-w-0'}>
        <div className="text-sm font-medium">{label}</div>
        {pendingInstall ? (
          <div className="mt-0.5 text-xs text-muted-foreground">Not installed.</div>
        ) : null}
      </div>
      <div className="ms-auto flex shrink-0 items-center gap-2">
        {pendingInstall ? <Button size="xs">Install</Button> : null}
        <SettingsSegmentedControl<'chat' | 'cli'>
          value={value}
          onChange={setValue}
          ariaLabel={`Open ${label} as`}
          size="sm"
          options={[
            { value: 'chat', label: 'Chat' },
            { value: 'cli', label: 'CLI' }
          ]}
        />
      </div>
    </div>
  )
}

function Lists({
  count,
  pendingInstallIndex = null
}: {
  count: number
  pendingInstallIndex?: number | null
}): React.JSX.Element {
  const agents = AGENTS.slice(0, count)
  return (
    // The Settings shell's density (44px rows, 9px padding) applies under its first child.
    <div className="settings-view-shell bg-background text-foreground">
      <div className="space-y-8 p-6">
        <SettingsGroup title="Default launch mode per agent" description="Opens new sessions as.">
          <SettingsGroupScrollRows rowCount={agents.length} label="Default launch mode per agent">
            {agents.map((agent, index) => (
              <LaunchModeRow
                key={agent}
                label={agent}
                pendingInstall={index === pendingInstallIndex}
              />
            ))}
          </SettingsGroupScrollRows>
        </SettingsGroup>
        <SettingsGroup title="Behavior">
          {/* Nested like the real setting: header and rows share one searchable wrapper. */}
          <div data-settings-row="" className="w-full">
            <SettingsRow
              label="Permissions for new chats"
              control={<span>Settings → Agents</span>}
            />
            <SettingsGroupScrollRows
              rowCount={agents.length}
              label="Permissions for new chats, by agent"
            >
              {agents.map((agent) => (
                <SettingsRow
                  key={agent}
                  label={agent}
                  control={<span className="text-xs text-muted-foreground">Own settings</span>}
                />
              ))}
            </SettingsGroupScrollRows>
          </div>
          <SettingsRow label="Row after the list" control={<span>Control</span>} />
        </SettingsGroup>
      </div>
    </div>
  )
}

function scrollListsToBottom(frame: HTMLElement): void {
  for (const scroller of frame.querySelectorAll<HTMLElement>('[data-settings-scroll-rows] > div')) {
    scroller.scrollTop = scroller.scrollHeight
  }
}

export const fiveRows = defineFixture({ width: 560, render: () => <Lists count={5} /> })
export const nineRowsTop = defineFixture({
  width: 560,
  render: () => <Lists count={9} pendingInstallIndex={2} />
})
export const nineRowsBottom = defineFixture({
  width: 560,
  render: () => <Lists count={9} pendingInstallIndex={2} />,
  interact: scrollListsToBottom
})
export const nineRowsNarrow = defineFixture({
  width: 390,
  render: () => <Lists count={9} pendingInstallIndex={2} />
})
