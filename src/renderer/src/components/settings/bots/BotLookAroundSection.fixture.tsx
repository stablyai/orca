import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { Bot } from '../../../../../shared/bot-types'
import {
  deviceTimeZone,
  type BotLookAround
} from '../../../../../shared/bots/look-around/bot-look-around'
import { BotLookAroundSection } from './BotLookAroundSection'

const now = Date.now()

function bot(lookAround?: BotLookAround): Bot {
  return {
    id: 'bot-scout',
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
    github: {},
    skillProjects: [],
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...(lookAround ? { lookAround } : {})
  }
}

// The host answers with the zone it reads the hours in: the setting's, else its own (New York here).
function look(setting?: BotLookAround, hostTimeZone = 'America/New_York') {
  const scout = bot(setting)
  return defineFixture({
    width: 420,
    setup: () =>
      stubBots([scout], undefined, {
        results: {
          'bots.activity': {
            activity: {
              workers: [],
              inProgress: [],
              completed: [],
              automations: [],
              waits: [],
              upNext: {
                state: {
                  running: false,
                  seenAt: 0,
                  lastLookedAt: now - 3_600_000,
                  tookMs: 180_000,
                  timeZone: setting?.timeZone ?? hostTimeZone
                },
                items: []
              }
            }
          }
        }
      }),
    render: () => (
      <div className="bg-sidebar p-4">
        <BotLookAroundSection bot={scout} update={async () => scout} />
      </div>
    )
  })
}

// A preset saved before zones existed: the hours follow the host's clock.
export const preset = look({ on: true, every: 'every-4h', weekdaysOnly: true, focus: '' })

// Custom hours set from a computer in Shanghai.
export const custom = look({
  on: true,
  every: 'every-2h',
  weekdaysOnly: true,
  focus: '',
  timeZone: 'Asia/Shanghai',
  custom: { on: true, intervalMinutes: 30, from: '09:00', to: '18:00' }
})

// Custom hours with no zone saved, on a host whose clock is this computer's: Use my zone still saves it.
export const unsavedZone = look(
  {
    on: true,
    every: 'every-2h',
    weekdaysOnly: true,
    focus: '',
    custom: { on: true, intervalMinutes: 30, from: '09:00', to: '18:00' }
  },
  deviceTimeZone()
)

// How often open: the shortcuts, then Custom.
export const choices = {
  ...preset,
  interact: async (frame: HTMLElement) => {
    await new Promise((resolve) => setTimeout(resolve, 150))
    frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
}
