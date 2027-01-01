import { useEffect, useRef, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Button } from '@/components/ui/button'
import {
  RailPage,
  RailPageBody,
  RAIL_PAGE_GUTTER_X,
  RailPageScroll
} from '@/components/rail-page/RailPage'
import { RailPageNav, RailPageToolbar } from '@/components/rail-page/RailPageToolbar'
import { makeAutomation, makeAutomationListRow } from '../automations-page-fixtures'
import { AutomationListLocalRow } from '../listing/AutomationListLocalRow'
import { AutomationListTableHeader } from '../listing/AutomationListTableHeader'
import type {
  ExternalAutomationUncheckedHost,
  ExternalAutomationUncheckedSummary
} from './external-automation-unchecked-hosts'
import { ExternalAutomationUncheckedHostsLine } from './ExternalAutomationUncheckedHostsLine'
import { AUTOMATIONS_FLUSH_TABS_CLASS } from '../use-automations-list-chrome'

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

const NOW = Date.UTC(2026, 10, 28, 12)
const HOUR = 60 * 60 * 1000
const rows = [
  { id: 'a-1', name: 'Nightly dependency audit', hostLabel: 'This computer', next: 9 },
  { id: 'a-2', name: 'Triage new issues', hostLabel: 'This computer', next: 1 },
  { id: 'a-3', name: 'Weekly release notes draft', hostLabel: 'This computer', next: 30 },
  { id: 'a-4', name: 'Flaky test sweep', hostLabel: 'This computer', next: 4 }
].map(({ id, name, hostLabel, next }) =>
  makeAutomationListRow({
    automation: makeAutomation({ id, name, nextRunAt: NOW + next * HOUR }),
    hostLabel
  })
)

function Rows(): React.JSX.Element {
  return (
    <>
      {rows.map((row) => (
        <AutomationListLocalRow
          key={row.key}
          row={row}
          isSelected={false}
          lastRunByAutomationId={new Map()}
          relativeNow={NOW}
          repoMap={new Map()}
          worktreeMap={new Map()}
          projectHostSetups={[]}
          sshConnectionStates={new Map()}
          runtimeStatusByEnvironmentId={new Map()}
          hostTargetFor={() => null}
          showHost
          onSelect={noop}
          onRunNow={noop}
          onEdit={noop}
          onToggle={noop}
          onSetEnabled={noop}
          onDeleteBatch={noop}
          inBatch={false}
          batchRows={null}
          stillOffered={(asked) => asked}
          onSelectionGesture={() => false}
          onOpenMenu={noop}
          onMenuOpenChange={noop}
          onClearSelection={noop}
          onDelete={noop}
        />
      ))}
    </>
  )
}

// The Automations page around the line: tabs above, the list (optionally with rows) below, on the page's gutters.
function Page({
  summary: initialSummary,
  withRows = false,
  dynamic = false
}: {
  summary: ExternalAutomationUncheckedSummary
  withRows?: boolean
  /** Retry succeeds; `window.__fixtureClearUnchecked()` / `__fixtureMakeUnremovable()` change the data under the line. */
  dynamic?: boolean
}): React.JSX.Element {
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [summary, setSummary] = useState<ExternalAutomationUncheckedSummary | null>(initialSummary)
  useEffect(() => {
    if (!dynamic) {
      return
    }
    // The host stays unchecked but can no longer be removed here (e.g. a managed server now serves it).
    const makeUnremovable = (): void =>
      setSummary((current) =>
        current
          ? { ...current, hosts: current.hosts.map((host) => ({ ...host, removal: null })) }
          : current
      )
    Object.assign(window, {
      __fixtureClearUnchecked: () => setSummary(null),
      __fixtureMakeUnremovable: makeUnremovable
    })
    return () => {
      Reflect.deleteProperty(window, '__fixtureClearUnchecked')
      Reflect.deleteProperty(window, '__fixtureMakeUnremovable')
    }
  }, [dynamic])
  return (
    <div className={withRows ? 'h-80' : 'h-64'}>
      <RailPage>
        <RailPageToolbar
          className={AUTOMATIONS_FLUSH_TABS_CLASS}
          start={
            <RailPageNav
              label="Automations"
              items={[
                { key: 'automations', label: 'Automations', current: true, onSelect: noop },
                { key: 'runs', label: 'Runs', current: false, onSelect: noop }
              ]}
            />
          }
          endRef={toolbarRef}
          end={
            <Button type="button" variant="outline" size="toolbar" onClick={noop}>
              Filters
            </Button>
          }
        />
        <div className={RAIL_PAGE_GUTTER_X}>
          <ExternalAutomationUncheckedHostsLine
            summary={summary}
            focusFallbackRef={toolbarRef}
            onRetry={() => {
              logRetry()
              if (dynamic) {
                setSummary(null)
              }
            }}
          />
        </div>
        <RailPageBody>
          <RailPageScroll className="scrollbar-sleek min-h-0 flex-1 overflow-auto">
            <div className="w-fit min-w-full">
              <AutomationListTableHeader showHost />
              {withRows ? <Rows /> : null}
            </div>
          </RailPageScroll>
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
export const rowsWide = defineFixture({
  width: 1000,
  render: () => <Page summary={one(devbox)} withRows />
})
export const rowsNarrow = defineFixture({
  width: 360,
  render: () => <Page summary={three} withRows />
})
export const dynamicOneHost = defineFixture({
  width: 1000,
  render: () => <Page summary={one(devbox)} withRows dynamic />
})
