// A bot panel's Automations rows for keyboard checks: Tab reaches each row's Pause and ⋯, and the row's
// hover card opens beside the panel, or below its row when the main view leaves no room for it. Plus
// sidebar bot and group rows, whose menus Shift+F10 opens.
import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  BotPanelFrame,
  botPanelPage,
  fixtureAutomation,
  fixtureChat,
  fixtureCos,
  stubBotPanel
} from '../../component-fixtures/fixture-bot-panel'
import type { BotActivity } from '../../../../shared/bots/bot-activity-model'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { BotSidebarRow } from './BotSidebarRow'

const ACTIVITY: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [
    fixtureAutomation('a-digest', 'Morning digest', 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'),
    fixtureAutomation('a-changelog', 'Weekly changelog', 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=16', {
      enabled: false
    }),
    {
      ...fixtureAutomation('a-triage', 'Label new issues', 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0'),
      failing: true,
      latestRunId: 'r-triage'
    }
  ],
  waits: [],
  upNext: { state: { running: false, seenAt: 1 }, items: [] }
}

/** The panel at `panelWidth` beside a main view `mainWidth` wide, its rect marked as the right sidebar's. */
function PanelBesideMain({
  panelWidth,
  mainWidth
}: {
  panelWidth: number
  mainWidth: number
}): React.JSX.Element {
  return (
    <div className="flex h-[720px]">
      <div className="flex min-w-0 flex-col gap-2 p-4" style={{ width: mainWidth }}>
        <p className="text-sm text-muted-foreground">Main view</p>
      </div>
      <div
        data-right-sidebar-panel=""
        className="flex h-full flex-col overflow-hidden [&>*]:min-h-0 [&>*]:flex-1"
        style={{ width: panelWidth }}
      >
        <BotPanelFrame />
      </div>
    </div>
  )
}

const panel = (panelWidth: number, mainWidth: number) =>
  defineFixture({
    width: panelWidth + mainWidth,
    store: botPanelPage(true, null),
    setup: stubBotPanel(ACTIVITY, fixtureCos),
    render: () => <PanelBesideMain panelWidth={panelWidth} mainWidth={mainWidth} />
  })

/** Room beside the panel: the card opens there. */
export const besideMain = panel(300, 600)
/** A narrow panel with room beside it. */
export const narrowPanel = panel(240, 600)
/** No room beside the panel: the card opens below its row. */
export const noRoomBeside = panel(240, 120)

/** With a wait, whose Cancel removes its row. */
export const withWait = defineFixture({
  width: 900,
  store: botPanelPage(true, null),
  setup: stubBotPanel(
    {
      ...ACTIVITY,
      waits: [fixtureAutomation('w-ci', 'CI on the release branch', 'FREQ=DAILY', { once: {} })]
    },
    fixtureCos
  ),
  render: () => <PanelBesideMain panelWidth={300} mainWidth={600} />
})

/** A chat with a running worker, whose row's card is the wider worker card. */
const WORKER_CHATS = [
  fixtureChat('home', 'Home Chat', {
    origin: 'home',
    tab: true,
    lastActiveAt: Date.now() - 4 * 60_000,
    running: [
      {
        key: 'w1',
        title: 'Draft the weekly release notes',
        branch: 'notes/weekly',
        state: 'running',
        startedAt: Date.now() - 26 * 60_000,
        dispatchId: 'w1'
      }
    ]
  })
]

const workers = (mainWidth: number) =>
  defineFixture({
    width: 300 + mainWidth,
    store: { ...botPanelPage(true, null), rightSidebarTab: 'bot-chats' as const },
    setup: stubBotPanel(ACTIVITY, fixtureCos, WORKER_CHATS),
    render: () => <PanelBesideMain panelWidth={300} mainWidth={mainWidth} />
  })

/** A worker row with room for its 360 px card beside the panel. */
export const workerBeside = workers(600)
/** A worker row without that room: its card opens below or above the row. */
export const workerNoRoom = workers(300)

function SidebarRow({ name }: { name: string }): React.JSX.Element {
  return (
    <BotSidebarRow
      avatar={<span className="size-8 rounded-md bg-muted" />}
      name={name}
      workspaceId={`folder:${name}`}
      hostId={LOCAL_EXECUTION_HOST_ID}
      status={null}
      isUnread={false}
      isActive={false}
      onOpen={() => {}}
      onRename={async () => {}}
      age="5m"
      line={<span className="truncate text-xs text-muted-foreground">Posted the weekly notes</span>}
      hoverDetails={() => null}
      menuItems={null}
      menuFooter={null}
    />
  )
}

/** Bot and group rows of the left sidebar, the last at the window's bottom. */
export const sidebarRows = defineFixture({
  width: 260,
  render: () => (
    <div className="flex h-[360px] flex-col justify-end bg-sidebar p-1">
      <SidebarRow name="Release crew" />
      <SidebarRow name="Docs helper" />
    </div>
  )
})
