import { atom, Box, read, set, Stack, Tab, Tabs } from 'orca'
import * as agents from './agents-panel'
import * as budgets from './budgets-panel'
import * as costs from './costs-panel'
import * as goals from './goals-panel'
import * as health from './health-panel'
import * as inbox from './inbox-panel'
import * as machines from './machines-panel'
import * as members from './members-panel'
import { hostOrgSwitcher } from './org-switcher'
import * as board from './panel'
import * as panels from './panels-panel'
import * as pipeline from './pipeline-panel'
import * as projects from './projects-panel'
import * as workers from './workers-panel'
import * as workflows from './workflows-panel'

const VIEWS = {
  board,
  pipeline,
  inbox,
  workers,
  goals,
  members,
  workflows,
  machines,
  budgets,
  agents,
  health,
  costs,
  projects,
  panels
}
type View = keyof typeof VIEWS
const isView = (value: string): value is View => Object.hasOwn(VIEWS, value)

const top = atom('board')
const orgView = atom<View>('members')
const moreView = atom<View>('health')

const READABLE_WIDTH = 960
const started = new Set<View>()
let pill: ReturnType<typeof hostOrgSwitcher> | null = null

/** A view starts polling the first time it is opened. */
function start(view: View): void {
  if (!started.has(view)) {
    started.add(view)
    VIEWS[view].setup()
  }
}

function openTop(value: string): void {
  set(top, value)
  if (value === 'org') {
    start(read(orgView))
  } else if (value === 'more') {
    start(read(moreView))
  } else if (isView(value)) {
    start(value)
  }
}

function openSub(group: typeof orgView, value: string): void {
  if (isView(value)) {
    set(group, value)
    start(value)
  }
}

export function setup(): void {
  pill = hostOrgSwitcher()
  start('board')
  // The tab's count is needed before the tab is opened.
  start('inbox')
}

function content(view: View, active: string) {
  const Content = VIEWS[view].default
  if (view !== active) {
    return null
  }
  // The board and pipeline use the full width; other views stay at a readable measure.
  return view === 'board' || view === 'pipeline' ? (
    <Content />
  ) : (
    <Box maxWidth={READABLE_WIDTH}>
      <Content />
    </Box>
  )
}

export default function FactoryPanel() {
  const Pill = pill
  const active = read(top)
  const org = read(orgView)
  const more = read(moreView)
  return (
    <Stack gap="md">
      {Pill ? <Pill /> : null}
      <Tabs label="Factory" value={active} onChange={openTop}>
        <Tab value="inbox" label="Needs you" count={inbox.waitingCount()}>
          {content('inbox', active)}
        </Tab>
        <Tab value="pipeline" label="Pipeline">
          {content('pipeline', active)}
        </Tab>
        <Tab value="board" label="Board">
          {content('board', active)}
        </Tab>
        <Tab value="workers" label="Workers">
          {content('workers', active)}
        </Tab>
        <Tab value="goals" label="Goals">
          {content('goals', active)}
        </Tab>
        <Tab value="org" label="Org">
          {active === 'org' ? (
            <Tabs label="Org" value={org} onChange={(value) => openSub(orgView, value)}>
              <Tab value="members" label="Members">
                {content('members', org)}
              </Tab>
              <Tab value="workflows" label="Workflows">
                {content('workflows', org)}
              </Tab>
              <Tab value="machines" label="Machines">
                {content('machines', org)}
              </Tab>
              <Tab value="budgets" label="Budgets">
                {content('budgets', org)}
              </Tab>
              <Tab value="agents" label="Agents">
                {content('agents', org)}
              </Tab>
            </Tabs>
          ) : null}
        </Tab>
        <Tab value="more" label="More">
          {active === 'more' ? (
            <Tabs label="More" value={more} onChange={(value) => openSub(moreView, value)}>
              <Tab value="health" label="Health">
                {content('health', more)}
              </Tab>
              <Tab value="costs" label="Costs">
                {content('costs', more)}
              </Tab>
              <Tab value="projects" label="Local hubs">
                {content('projects', more)}
              </Tab>
              <Tab value="panels" label="Panels">
                {content('panels', more)}
              </Tab>
            </Tabs>
          ) : null}
        </Tab>
      </Tabs>
    </Stack>
  )
}
