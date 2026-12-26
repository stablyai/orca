import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { Bot } from '#shared/bot-types'
import type { BotModelRelay } from '#shared/bots/bot-model-relay'
import {
  emptyRelayState,
  withRelayCooldown,
  type BotModelRelayRuntimeState
} from '#shared/bots/bot-model-relay-state'
import { BotModelRelaySection } from './BotModelRelaySection'

const config: BotModelRelay = {
  enabled: true,
  backups: [
    {
      slot: 2,
      enabled: true,
      agent: 'claude',
      launch: { model: 'backup-model-a', options: { effort: 'high' } }
    },
    {
      slot: 3,
      enabled: true,
      agent: 'opencode',
      launch: { model: 'fallback-model-b', options: { effort: 'medium' } }
    }
  ]
}

const now = Date.now()

const bot: Bot = {
  id: 'bot-relay-demo',
  name: 'Sample bot',
  hostId: 'local',
  folder: 'sample-bot',
  folderWorkspaceId: 'fw-sample',
  agent: 'codex',
  launch: { model: 'primary-model-a', options: { effort: 'high' } },
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-sample',
  modelRelay: config,
  createdAt: 1,
  updatedAt: 1
}

function stateWith(patch: Partial<BotModelRelayRuntimeState>): BotModelRelayRuntimeState {
  return { ...emptyRelayState(bot.id, now - 5_000), ...patch }
}

function panel(_state?: BotModelRelayRuntimeState) {
  return (
    <div className="@container w-full bg-sidebar p-2">
      <BotModelRelaySection bot={bot} readOnly={false} offline={false} />
    </div>
  )
}

function setupState(state: BotModelRelayRuntimeState): () => void {
  return () => {
    stubBots([bot], undefined, {
      results: {
        'bots.modelRelay.read': { botId: bot.id, config, state }
      }
    })
  }
}

const defaultState = stateWith({ activeSlot: 1 })

export const defaultRows = defineFixture({
  width: 360,
  setup: setupState(defaultState),
  render: () => panel(defaultState)
})

export const activeBackup = defineFixture({
  width: 360,
  setup: setupState(
    withRelayCooldown(
      stateWith({
        activeSlot: 2,
        switchback: {
          targetSlot: 1,
          sourceSlot: 2,
          armedAt: now - 2_000,
          sessions: ['chat-sample'],
          failedTurnId: 'turn-1'
        }
      }),
      1,
      { until: now + 10 * 60_000, at: now - 2_000, reason: 'rate_limited' }
    )
  ),
  render: () => {
    const state = withRelayCooldown(
      stateWith({
        activeSlot: 2,
        switchback: {
          targetSlot: 1,
          sourceSlot: 2,
          armedAt: now - 2_000,
          sessions: ['chat-sample'],
          failedTurnId: 'turn-1'
        }
      }),
      1,
      { until: now + 10 * 60_000, at: now - 2_000, reason: 'rate_limited' }
    )
    return panel(state)
  }
})

export const taskDoneWaiting = defineFixture({
  width: 360,
  setup: () => {
    const state = withRelayCooldown(
      stateWith({
        activeSlot: 2,
        switchback: {
          targetSlot: 1,
          sourceSlot: 2,
          armedAt: now - 2_000,
          completedAt: now - 1_000,
          sessions: ['chat-sample'],
          failedTurnId: 'turn-1'
        }
      }),
      1,
      { until: now + 8 * 60_000, at: now - 2_000, reason: 'usage_limit' }
    )
    stubBots([bot], undefined, {
      results: { 'bots.modelRelay.read': { botId: bot.id, config, state } }
    })
  },
  render: () =>
    panel(
      withRelayCooldown(
        stateWith({
          activeSlot: 2,
          switchback: {
            targetSlot: 1,
            sourceSlot: 2,
            armedAt: now - 2_000,
            completedAt: now - 1_000,
            sessions: ['chat-sample'],
            failedTurnId: 'turn-1'
          }
        }),
        1,
        { until: now + 8 * 60_000, at: now - 2_000, reason: 'usage_limit' }
      )
    )
})

export const halted = defineFixture({
  width: 360,
  setup: () => {
    const state = stateWith({
      halted: {
        at: now - 1_000,
        fromSlot: 3,
        failures: [
          { slot: 1, reason: 'usage_limit' },
          { slot: 2, reason: 'rate_limited' },
          { slot: 3, reason: 'provider_exit' }
        ],
        sessionId: 'chat-sample',
        turnId: 'turn-3',
        reason: 'provider_exit'
      }
    })
    stubBots([bot], undefined, {
      results: { 'bots.modelRelay.read': { botId: bot.id, config, state } }
    })
  },
  render: () =>
    panel(
      stateWith({
        halted: {
          at: now - 1_000,
          fromSlot: 3,
          failures: [
            { slot: 1, reason: 'usage_limit' },
            { slot: 2, reason: 'rate_limited' },
            { slot: 3, reason: 'provider_exit' }
          ],
          sessionId: 'chat-sample',
          turnId: 'turn-3',
          reason: 'provider_exit'
        }
      })
    )
})

export const confirmSwitch = defineFixture({
  width: 360,
  setup: setupState(defaultState),
  render: () => panel(defaultState),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-model-relay-switch="2"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})

export const pickerOpen = defineFixture({
  width: 520,
  setup: setupState(defaultState),
  render: () => panel(defaultState),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-model-relay-edit="2"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})

export const narrowDark = defineFixture({
  width: 280,
  setup: setupState(defaultState),
  render: () => panel(defaultState)
})

const piBot: Bot = {
  ...bot,
  agent: 'pi',
  launch: { model: 'provider-a/model-alpha', options: { effort: 'medium' } },
  modelRelay: {
    enabled: false,
    backups: [
      {
        slot: 2,
        enabled: true,
        agent: 'pi',
        launch: { model: 'provider-a/model-beta', options: { effort: 'medium' } }
      },
      {
        slot: 3,
        enabled: true,
        agent: 'claude',
        launch: { model: 'model-gamma', options: { effort: 'high' } }
      }
    ]
  }
}

export const narrowPanel = defineFixture({
  width: 265,
  setup: () =>
    stubBots([piBot], undefined, {
      results: {
        'bots.modelRelay.read': {
          botId: piBot.id,
          config: piBot.modelRelay,
          state: stateWith({ activeSlot: 2 })
        },
        'agentSession.modelCatalog': {
          origin: 'live',
          models: [
            { id: 'provider-a/model-alpha', label: 'Model Alpha', efforts: [] },
            { id: 'provider-a/model-beta', label: 'Model Beta', efforts: [] },
            { id: 'model-gamma', label: 'Model Gamma', efforts: [] }
          ]
        }
      }
    }),
  render: () => (
    <div className="@container w-full bg-sidebar p-2">
      <BotModelRelaySection bot={piBot} readOnly={false} offline={false} />
    </div>
  )
})

/** Automatic relay is off: clicking a model asks to switch to it instead of opening the picker. */
export const manualPick = defineFixture({
  ...narrowPanel,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-model-relay-pick="3"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})

const overrideBot: Bot = {
  ...bot,
  agent: 'codex',
  launch: { model: 'model-primary', options: { effort: 'high' } },
  modelRelay: {
    enabled: false,
    backups: [
      {
        slot: 2,
        enabled: true,
        agent: 'claude',
        launch: { model: 'model-backup', options: { effort: 'medium' } }
      },
      {
        slot: 3,
        enabled: true,
        agent: 'opencode',
        launch: { model: 'model-fallback', options: { effort: 'high' } }
      }
    ]
  }
}

/** Home Chat picked an out-of-chain model in the composer; Model 1 stays intact and no slot is active. */
export const temporaryOverride = defineFixture({
  width: 280,
  setup: () =>
    stubBots([overrideBot], undefined, {
      results: {
        'bots.modelRelay.read': {
          botId: overrideBot.id,
          config: overrideBot.modelRelay,
          state: stateWith({
            activeSlot: 3,
            override: {
              agent: 'opencode',
              launch: { model: 'model-temp' },
              sessionId: 'chat-sample',
              at: now - 1_000
            }
          })
        },
        'agentSession.modelCatalog': {
          origin: 'live',
          models: [
            { id: 'model-primary', label: 'Model Primary', efforts: [] },
            { id: 'model-backup', label: 'Model Backup', efforts: [] },
            { id: 'model-fallback', label: 'Model Fallback', efforts: [] },
            { id: 'model-temp', label: 'Model Temp', efforts: [] }
          ]
        }
      }
    }),
  render: () => (
    <div className="@container w-full bg-sidebar p-2">
      <BotModelRelaySection bot={overrideBot} readOnly={false} offline={false} />
    </div>
  )
})

/** Clicking Model 1 during a temporary override shows the inline confirmation and switch button. */
export const temporaryOverrideConfirm = defineFixture({
  ...temporaryOverride,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-model-relay-pick="1"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})

/** The question opens under the picked model, not below the whole list. */
export const manualPickFirst = defineFixture({
  ...narrowPanel,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-model-relay-pick="1"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})
