import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RailPage, RailPageBody, RAIL_PAGE_GUTTER_X } from '@/components/rail-page/RailPage'
import { RailPageNav, RailPageToolbar } from '@/components/rail-page/RailPageToolbar'
import { AutomationListTableHeader } from '../listing/AutomationListTableHeader'
import type {
  ExternalAutomationUncheckedHost,
  ExternalAutomationUncheckedSummary
} from './external-automation-unchecked-hosts'
import { ExternalAutomationUncheckedHostsLine } from './ExternalAutomationUncheckedHostsLine'

const noop = (): void => {}
// Lets an interaction check see that Retry fired.
const logRetry = (): void => console.info('[fixture] retry')

const sshHost = (label: string, reason: string): ExternalAutomationUncheckedHost => ({
  key: `ssh:${label}`,
  label,
  reasons: [reason],
  entry: null,
  removal: { hostId: `ssh:${label}`, target: { kind: 'ssh', targetId: label } }
})

const devbox = sshHost('devbox', 'ssh: connect to host devbox port 22: Connection refused')
const longHost = sshHost('build-server-west-2.internal', 'Timed out after 10s')
const laptop = sshHost('laptop', 'Host key verification failed')
const thisComputer: ExternalAutomationUncheckedHost = {
  key: 'self',
  label: 'This computer',
  reasons: ['openclaw exited with code 1'],
  entry: null,
  removal: null
}

const one = (host: ExternalAutomationUncheckedHost): ExternalAutomationUncheckedSummary => ({
  text: `Couldn't check ${host.label}`,
  hosts: [host]
})
const three: ExternalAutomationUncheckedSummary = {
  text: "Couldn't check 3 hosts",
  hosts: [devbox, longHost, laptop]
}

// The Automations page around the line: tabs above, the list's header below, on the page's gutters.
function Page({ summary }: { summary: ExternalAutomationUncheckedSummary }): React.JSX.Element {
  return (
    <div className="h-64">
      <RailPage>
        <RailPageToolbar
          start={
            <RailPageNav
              label="Automations"
              items={[
                { key: 'automations', label: 'Automations', current: true, onSelect: noop },
                { key: 'runs', label: 'Runs', current: false, onSelect: noop }
              ]}
            />
          }
        />
        <div className={RAIL_PAGE_GUTTER_X}>
          <ExternalAutomationUncheckedHostsLine summary={summary} onRetry={logRetry} />
        </div>
        <RailPageBody>
          <AutomationListTableHeader showHost />
        </RailPageBody>
      </RailPage>
    </div>
  )
}

const openMenu = async (): Promise<void> => {
  document
    .querySelector<HTMLElement>('button[aria-label="Host actions"]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await new Promise((resolve) => setTimeout(resolve, 300))
}

export const oneHostWide = defineFixture({
  width: 1000,
  render: () => <Page summary={one(devbox)} />
})
export const oneHostNarrow = defineFixture({
  width: 360,
  render: () => <Page summary={one(devbox)} />
})
export const longHostNarrow = defineFixture({
  width: 360,
  render: () => <Page summary={one(longHost)} />
})
export const longHostWide = defineFixture({
  width: 1000,
  render: () => <Page summary={one(longHost)} />
})
export const threeHostsWide = defineFixture({ width: 1000, render: () => <Page summary={three} /> })
export const threeHostsNarrow = defineFixture({
  width: 360,
  render: () => <Page summary={three} />
})
export const oneHostMenuOpen = defineFixture({
  width: 1000,
  render: () => <Page summary={one(devbox)} />,
  interact: openMenu
})
export const threeHostsMenuOpenNarrow = defineFixture({
  width: 360,
  render: () => <Page summary={three} />,
  interact: openMenu
})
export const thisComputerOnly = defineFixture({
  width: 1000,
  render: () => <Page summary={one(thisComputer)} />
})
