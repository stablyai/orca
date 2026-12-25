import { Plus } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { RailPage } from '@/components/rail-page/RailPage'
import {
  RailPageHeader,
  RailPagePrimaryButton,
  RailPageRefreshButton
} from '@/components/rail-page/RailPageHeader'
import { RailPageNav } from '@/components/rail-page/RailPageToolbar'
import {
  makeAutomation,
  makeAutomationListRow,
  makeBot,
  makeBotAutomation
} from '../automations-page-fixtures'
import type { AutomationHostCatalogView } from '../hosts/use-automation-host-catalog'
import { ExternalAutomationUncheckedHostsLine } from '../external/ExternalAutomationUncheckedHostsLine'
import { AUTOMATIONS_FLUSH_BAND_CLASS } from '../use-automations-list-chrome'
import { buildAutomationListViewItems, EMPTY_AUTOMATION_LIST_FILTER } from './automation-list-view'
import { AutomationsListPanel } from './AutomationsListPanel'

const noop = (): void => {}
const NOW = Date.UTC(2026, 10, 28, 12)
const HOUR = 60 * 60 * 1000
const NAMES = [
  'Nightly dependency audit',
  'Triage new issues',
  'Weekly release notes draft',
  'Flaky test sweep',
  'Summarize PR reviews',
  'Sync release board',
  'Audit stale worktrees',
  'Check on CI owners'
]

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    makeAutomationListRow({
      automation: makeAutomation({
        id: `a-${index}`,
        name: `${NAMES[index % NAMES.length]}${index >= NAMES.length ? ` ${index + 1}` : ''}`,
        enabled: index % 5 !== 4,
        nextRunAt: NOW + (index + 1) * HOUR
      })
    })
  )

const hostCatalog: AutomationHostCatalogView = {
  catalog: {
    entries: [],
    byStableKey: new Map(),
    hydration: {
      runtimeCatalogSettled: true,
      desktopSshHydrated: true,
      runtimeSshHydratedByEnvironmentId: new Map(),
      savedRuntimeEnvironmentIds: new Set(),
      orphanSettledAuthorityKeys: new Set(),
      unavailableAuthorityKeys: new Set()
    }
  },
  entries: [],
  resolution: { effective: { kind: 'all' }, entry: null, status: 'all', announceFallback: false },
  desktopAliasEnvironmentId: null,
  rows: { rows: [], automations: [], capturedOwners: new Map(), groups: [], answered: true },
  hostKeysWithRows: new Set(),
  loadCounts: { failedHostCount: 0, totalHostCount: 1 },
  selectHost: noop,
  recover: noop,
  refreshHosts: noop,
  notifyAuthorityChange: noop
}

// The list page as AutomationsPageListPanel composes it: header, tabs and status line over the real list panel.
function Page({
  count,
  height,
  unchecked = false,
  rows = rowsOf(count)
}: {
  count: number
  height: number
  unchecked?: boolean
  rows?: ReturnType<typeof rowsOf>
}): React.JSX.Element {
  const items = buildAutomationListViewItems({ rows, externalEntries: [] })
  return (
    <div style={{ height }}>
      <RailPage>
        <RailPageHeader
          title="Automations"
          count={count}
          className={AUTOMATIONS_FLUSH_BAND_CLASS}
          actions={
            <>
              <RailPageRefreshButton label="Refresh automations" busy={false} onRefresh={noop} />
              <RailPagePrimaryButton
                icon={<Plus className="size-3.5" />}
                label="New Automation"
                aria-label="New Automation"
                onClick={noop}
              />
            </>
          }
        />
        <AutomationsListPanel
          tabs={
            <RailPageNav
              label="Automations"
              items={[
                { key: 'automations', label: 'Automations', current: true, onSelect: noop },
                { key: 'runs', label: 'Runs', current: false, onSelect: noop }
              ]}
            />
          }
          notice={null}
          hasListItems={count > 0}
          hasFilteredListItems={count > 0}
          listSearchQuery=""
          isListSearchQueryTooLarge={false}
          onListSearchQueryChange={noop}
          listFilter={EMPTY_AUTOMATION_LIST_FILTER}
          onListFilterChange={noop}
          searchCounts={{ hostRowCount: count, visibleRowCount: count, searchActive: false }}
          hostCatalog={hostCatalog}
          uncheckedHostsLine={(focusFallbackRef) => (
            <ExternalAutomationUncheckedHostsLine
              summary={
                unchecked
                  ? {
                      text: "Couldn't check 2 hosts",
                      hosts: [
                        { key: 'a', label: 'devbox', reasons: [], entry: null, removal: null },
                        { key: 'b', label: 'laptop', reasons: [], entry: null, removal: null }
                      ]
                    }
                  : null
              }
              focusFallbackRef={focusFallbackRef}
              onRetry={noop}
            />
          )}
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

const scrollList = async (frame: HTMLElement): Promise<void> => {
  frame.querySelector('[data-contextual-tour-target="automations-list"]')?.scrollBy(0, 160)
  await new Promise((resolve) => setTimeout(resolve, 100))
}

const WIDE = 1100
const NARROW = 420

export const emptyWide = defineFixture({
  setup: () => stubBots([]),
  width: WIDE,
  render: () => <Page count={0} height={560} />
})
export const oneWide = defineFixture({
  setup: () => stubBots([]),
  width: WIDE,
  render: () => <Page count={1} height={560} />
})
export const typicalWide = defineFixture({
  setup: () => stubBots([]),
  width: WIDE,
  render: () => <Page count={6} height={560} unchecked />
})
export const manyWide = defineFixture({
  setup: () => stubBots([]),
  width: WIDE,
  render: () => <Page count={24} height={560} unchecked />
})
export const manyWideScrolled = defineFixture({
  setup: () => stubBots([]),
  width: WIDE,
  render: () => <Page count={24} height={560} unchecked />,
  interact: scrollList
})
export const emptyNarrow = defineFixture({
  setup: () => stubBots([]),
  width: NARROW,
  render: () => <Page count={0} height={420} />
})
export const oneNarrow = defineFixture({
  setup: () => stubBots([]),
  width: NARROW,
  render: () => <Page count={1} height={420} />
})
export const typicalNarrow = defineFixture({
  setup: () => stubBots([]),
  width: NARROW,
  render: () => <Page count={6} height={420} unchecked />
})
export const manyNarrowShort = defineFixture({
  setup: () => stubBots([]),
  width: NARROW,
  render: () => <Page count={24} height={320} unchecked />
})
export const manyNarrowShortScrolled = defineFixture({
  setup: () => stubBots([]),
  width: NARROW,
  render: () => <Page count={24} height={320} unchecked />,
  interact: scrollList
})

// A project automation beside bot automations that run in a new conversation, the bot's Chat and a named chat.
const botRows = [
  makeAutomationListRow({
    automation: makeAutomation({
      id: 'p-1',
      name: 'Nightly dependency audit',
      nextRunAt: NOW + HOUR
    })
  }),
  makeAutomationListRow({
    automation: makeBotAutomation(
      { runsIn: 'new' },
      { id: 'b-new', name: 'Triage new issues', nextRunAt: NOW + 2 * HOUR }
    )
  }),
  makeAutomationListRow({
    automation: makeBotAutomation(
      { runsIn: 'chat' },
      { id: 'b-chat', name: 'Morning digest', nextRunAt: NOW + 3 * HOUR }
    )
  }),
  makeAutomationListRow({
    automation: makeBotAutomation(
      { runsIn: 'chat', chat: { sessionId: 'chat-fixture-release', title: 'Release triage' } },
      { id: 'b-named', name: 'Release follow-up', nextRunAt: NOW + 4 * HOUR }
    )
  })
]

export const botsWide = defineFixture({
  setup: () => stubBots([makeBot()]),
  width: WIDE,
  render: () => <Page count={botRows.length} height={440} rows={botRows} />
})

// The agent icon's tooltip on the bot's Chat row.
export const botChatAgentTooltip = defineFixture({
  setup: () => stubBots([makeBot()]),
  width: WIDE,
  render: () => <Page count={botRows.length} height={440} rows={botRows} />,
  interact: async (frame) => {
    const trigger = frame.querySelector(
      '[data-automation-row-id$="b-chat"] [data-slot="tooltip-trigger"]'
    )
    trigger?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await new Promise((resolve) => setTimeout(resolve, 900))
  }
})

const selectMixedRows = async (frame: HTMLElement): Promise<void> => {
  const modifier = navigator.userAgent.includes('Mac') ? { metaKey: true } : { ctrlKey: true }
  for (const suffix of ['a-0', 'a-1', 'a-4']) {
    const row = frame.querySelector<HTMLElement>(`[data-automation-row-id$="${suffix}"]`)
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...modifier }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
}

export const multiSelectedWide = defineFixture({
  setup: () => stubBots([]),
  width: WIDE,
  render: () => <Page count={6} height={560} />,
  interact: selectMixedRows
})

export const multiSelectedNarrow = defineFixture({
  setup: () => stubBots([]),
  width: NARROW,
  render: () => <Page count={6} height={460} />,
  interact: selectMixedRows
})
