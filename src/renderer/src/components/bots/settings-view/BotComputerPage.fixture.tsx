// Settings › Computer: a bot before, during and after its move to a paired server.
import type { Bot } from '#shared/bot-types'
import type { BotMoveCheck, BotMoveProgress } from '#shared/bots/moving/bot-move'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { BotComputerPage } from './BotComputerPage'
import { BotSettingsRoot } from './BotSettingsRoot'

const MOVE_ID = '7b0e6c1e-3f0a-4a52-9d55-0d5a1f6b2c11'

const scout: Bot = {
  id: 'scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'fw-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

const server = (id: string, name: string): PublicKnownRuntimeEnvironment => ({
  id,
  name,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [{ id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://localhost:6768' }],
  preferredEndpointId: 'ws'
})
const home = server('home', 'Home server')
const office = server('office', 'Office Mac')

const leftovers: BotMoveCheck['leftovers'] = [
  { code: 'github' },
  { code: 'tool-keys', names: ['npm'] },
  { code: 'computer-automations', names: ['Daily check'] }
]
const ready: BotMoveCheck = {
  problems: [],
  contents: { bytes: 12_582_912, chats: 8, items: 23, automations: 2 },
  leftovers
}
const blocked: BotMoveCheck = {
  problems: [
    { code: 'outdated', side: 'to' },
    { code: 'workers-running', side: 'from', names: ['Update the changelog'] }
  ],
  contents: null,
  leftovers: []
}
const sending: BotMoveProgress = {
  id: MOVE_ID,
  botId: 'scout',
  from: null,
  to: 'home',
  fromName: 'desktop',
  toName: 'Home server',
  newBotId: null,
  state: 'moving',
  step: 'send',
  sentBytes: 7_800_000,
  totalBytes: 12_582_912,
  committed: false,
  leftovers
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function at({
  bot = scout,
  servers = [home],
  check = ready,
  move,
  root = false,
  press,
  offline = false
}: {
  bot?: Bot
  servers?: PublicKnownRuntimeEnvironment[]
  check?: BotMoveCheck
  move?: BotMoveProgress
  root?: boolean
  /** The button to press once the page shows. */
  press?: 'Move…' | 'Move back'
  offline?: boolean
}) {
  return defineFixture({
    width: 440,
    store: { runtimeEnvironments: servers },
    setup: () => {
      stubBots([bot], undefined, {
        results: { 'bots.move.list': { moves: move ? [move] : [] }, 'bots.move.check': check }
      })
      if (offline) {
        setBotHostListing({
          hosts: [
            { hostId: 'local', state: 'live' },
            { hostId: bot.hostId, state: 'offline' }
          ],
          updateNeeded: []
        })
      }
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="@container/settings-view flex flex-col gap-[18px] bg-background p-4">
          {root ? (
            <BotSettingsRoot
              bot={bot}
              home={null}
              update={async () => bot}
              open={() => {}}
              onDeleted={() => {}}
            />
          ) : (
            <BotComputerPage bot={bot} folderPath="~/.orca/bots/scout" />
          )}
        </div>
      </ConfirmationDialogProvider>
    ),
    ...(press
      ? {
          interact: async (frame: HTMLElement) => {
            await pause(200)
            ;[...frame.querySelectorAll('button')]
              .find((button) => button.textContent === press)
              ?.click()
            await pause(300)
          }
        }
      : {})
  })
}

const movedScout: Bot = {
  ...scout,
  id: 'scout-2',
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: renderer-listed remote bots carry a runtime ExecutionHostId at runtime.
  hostId: 'runtime:home' as Bot['hostId']
}

export const idle = at({})
export const pickReady = at({ press: 'Move…' })
export const pickSeveral = at({ press: 'Move…', servers: [home, office] })
export const pickBlocked = at({ press: 'Move…', servers: [office], check: blocked })
export const nonePaired = at({ press: 'Move…', servers: [] })
export const moving = at({ move: sending })
export const movingRoot = at({ move: sending, root: true })
export const interrupted = at({
  move: {
    ...sending,
    state: 'interrupted',
    error: { kind: 'connection', text: 'closed', retrying: true }
  }
})
const done: BotMoveProgress = {
  ...sending,
  newBotId: 'scout-2',
  state: 'done',
  step: 'start',
  sentBytes: 12_582_912,
  committed: true,
  keptAt: new Date(2026, 11, 30, 18, 0).getTime()
}
const clear: BotMoveProgress = { ...done, leftovers: [] }
const goingBack: BotMoveProgress = {
  ...sending,
  botId: 'scout-2',
  from: 'home',
  to: null,
  fromName: 'Home server',
  toName: 'desktop',
  back: true
}

export const moved = at({ bot: movedScout, move: done })
export const movedCleared = at({ bot: movedScout, move: clear })
export const backConfirm = at({ bot: movedScout, move: clear, press: 'Move back' })
export const backBlocked = at({
  bot: movedScout,
  move: clear,
  press: 'Move back',
  check: {
    problems: [{ code: 'workers-running', side: 'from', names: ['Update the changelog'] }],
    contents: null,
    leftovers: []
  }
})
export const movingBack = at({ bot: movedScout, move: goingBack })
export const movedBack = at({
  move: {
    ...clear,
    ...goingBack,
    newBotId: 'scout',
    state: 'done',
    step: 'start',
    committed: true,
    leftovers: [],
    keptAt: new Date(2026, 11, 31, 9, 20).getTime()
  }
})
export const movedOffline = at({ bot: movedScout, move: clear, offline: true })
