import React from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { RailPageNav } from '@/components/rail-page/RailPageToolbar'
import { makeAutomation, makeAutomationListRow } from '../automations-page-fixtures'
import type { ExternalAutomationUncheckedHost } from '../external/external-automation-unchecked-hosts'
import type { AutomationHostCatalogView } from '../hosts/use-automation-host-catalog'
import { AutomationsListPanel } from './AutomationsListPanel'
import { buildAutomationListViewItems, EMPTY_AUTOMATION_LIST_FILTER } from './automation-list-view'

// Invented names only.
const NOW = Date.UTC(2026, 10, 9, 15, 0)
const HOUR = 60 * 60 * 1000
const NARROW = 340
const DEFAULT = 960

const rows = [
  makeAutomationListRow({
    automation: makeAutomation({
      id: 'a-1',
      name: 'Nightly dependency check',
      nextRunAt: NOW + 3 * HOUR
    })
  }),
  makeAutomationListRow({
    automation: makeAutomation({
      id: 'a-2',
      name: 'Weekly changelog draft',
      agentId: 'codex',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0',
      nextRunAt: NOW + 40 * HOUR
    })
  }),
  makeAutomationListRow({
    automation: makeAutomation({
      id: 'a-3',
      name: 'Triage new issues',
      nextRunAt: NOW + HOUR / 5
    })
  })
]
const items = buildAutomationListViewItems({ rows, externalEntries: [] })

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dev-only fixture; the panel reads only entries, resolution, loadCounts and rows.capturedOwners.
const hostCatalog = {
  entries: [],
  resolution: { effective: { kind: 'all' }, entry: null, status: 'all', announceFallback: false },
  loadCounts: { failedHostCount: 0, totalHostCount: 1 },
  rows: { capturedOwners: new Map() }
} as unknown as AutomationHostCatalogView

function host(
  label: string,
  removable = true,
  reason = 'Timed out after 10s'
): ExternalAutomationUncheckedHost {
  return {
    key: `host:${label}`,
    label,
    reasons: [reason],
    removal: removable ? { hostId: `ssh:${label}`, target: { kind: 'ssh', targetId: label } } : null
  }
}

const noop = (): void => {}

function Scene({
  hosts,
  retrying = false,
  onRetry = noop
}: {
  hosts: ExternalAutomationUncheckedHost[]
  retrying?: boolean
  onRetry?: () => void
}): React.JSX.Element {
  const label = 'Automations'
  return (
    <div className="flex h-[420px] bg-worktree-sidebar">
      <RailPage>
        <RailPageHeader title={label} />
        <AutomationsListPanel
          tabs={
            <RailPageNav
              label={label}
              items={[
                { key: 'automations', label, current: true, onSelect: noop },
                { key: 'runs', label: 'Runs', current: false, onSelect: noop }
              ]}
            />
          }
          notice={null}
          hasListItems
          hasFilteredListItems
          listSearchQuery=""
          isListSearchQueryTooLarge={false}
          onListSearchQueryChange={noop}
          listFilter={EMPTY_AUTOMATION_LIST_FILTER}
          onListFilterChange={noop}
          searchCounts={{ hostRowCount: 3, visibleRowCount: 3, searchActive: false }}
          hostCatalog={hostCatalog}
          externalManagersUnchecked={{ hosts, retrying, onRetry }}
          onSelectHost={noop}
          onRecoverHost={noop}
          sortedListItems={items}
          listSort={null}
          onListSortChange={noop}
          selectedRowKey={null}
          selectedExternalKey={null}
          relativeNow={NOW}
          repoMap={new Map()}
          worktreeMap={new Map()}
          projectHostSetups={[]}
          sshConnectionStates={new Map()}
          runtimeStatusByEnvironmentId={new Map()}
          hostTargetFor={() => null}
          isActionEnabled={() => true}
          externalActionKey={null}
          selectAutomationRow={noop}
          selectExternalKey={noop}
          setActivePaneTab={noop}
          runNow={noop}
          openEditDialog={noop}
          toggleAutomation={noop}
          requestDeleteAutomation={noop}
          requestExternalAction={noop}
          openCreateDialog={noop}
          onOpenDetail={noop}
        />
      </RailPage>
    </div>
  )
}

const ONE = [host('devbox')]
const THREE = [host('devbox'), host('laptop'), host('ci-runner')]
const LONG = [host('build-server-west-2.internal')]
const UNREMOVABLE = [host('This computer', false)]
const LONG_MENU = [host('devbox'), host('build-server-west-2.internal.example-team.dev')]

function openMenu(frame: HTMLElement): void {
  const trigger = frame.querySelector<HTMLElement>(
    '[data-external-managers="unchecked"] button[aria-haspopup="menu"]'
  )
  trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
}

export const noneNarrow = defineFixture({ width: NARROW, render: () => <Scene hosts={[]} /> })
export const noneDefault = defineFixture({ width: DEFAULT, render: () => <Scene hosts={[]} /> })
export const oneNarrow = defineFixture({ width: NARROW, render: () => <Scene hosts={ONE} /> })
export const oneDefault = defineFixture({ width: DEFAULT, render: () => <Scene hosts={ONE} /> })
export const threeNarrow = defineFixture({ width: NARROW, render: () => <Scene hosts={THREE} /> })
export const threeDefault = defineFixture({ width: DEFAULT, render: () => <Scene hosts={THREE} /> })
export const longNarrow = defineFixture({ width: NARROW, render: () => <Scene hosts={LONG} /> })
export const unremovableNarrow = defineFixture({
  width: NARROW,
  render: () => <Scene hosts={UNREMOVABLE} />
})
export const oneMenuOpen = defineFixture({
  width: NARROW,
  render: () => <Scene hosts={ONE} />,
  interact: openMenu
})
export const threeMenuOpen = defineFixture({
  width: NARROW,
  render: () => <Scene hosts={THREE} />,
  interact: openMenu
})
export const retryingNarrow = defineFixture({
  width: NARROW,
  render: () => <Scene hosts={ONE} retrying />
})
export const longMenuOpen = defineFixture({
  width: NARROW,
  render: () => <Scene hosts={LONG_MENU} />,
  interact: openMenu
})

// Retry that succeeds: "Checking…" for a moment, then the line goes away.
function RetrySucceedsScene(): React.JSX.Element {
  const [hosts, setHosts] = React.useState(ONE)
  const [retrying, setRetrying] = React.useState(false)
  return (
    <Scene
      hosts={hosts}
      retrying={retrying}
      onRetry={() => {
        setRetrying(true)
        window.setTimeout(() => {
          setHosts([])
          setRetrying(false)
        }, 600)
      }}
    />
  )
}
export const retrySucceeds = defineFixture({ width: NARROW, render: () => <RetrySucceedsScene /> })
