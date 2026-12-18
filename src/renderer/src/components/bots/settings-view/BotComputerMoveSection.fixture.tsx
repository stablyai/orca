// Visual fixtures covering Bot Settings › Computer migration ready, uncertain, retired, and post-move states.
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { BOTS_MOVE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { type BotSettingsPage, setBotSettingsPlace } from './bot-settings-place'
import { BotSettingsView } from './BotSettingsView'
import { stubMoveHostApi } from './computer-move/bot-move-fixture-answers'

const now = Date.now()

const moveBot: Bot = {
  id: 'bot-builder',
  name: 'Bot builder',
  hostId: 'local',
  folder: 'bot-builder',
  folderWorkspaceId: 'fw-builder',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  google: true,
  skillProjects: [],
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

const studio: PublicKnownRuntimeEnvironment = {
  id: 'studio',
  name: 'Design studio Mac mini in the back office',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: 'studio'
}

const store = {
  projects: [],
  repos: [],
  folderWorkspaces: [
    makeFolderWorkspace({
      id: 'fw-builder',
      name: 'Bot builder',
      folderPath: '/Users/owner/.orca/bots/bot-builder'
    })
  ]
}

function moveFixture(page: BotSettingsPage | null, bot: Bot, more?: () => void) {
  return defineFixture({
    width: 380,
    store,
    setup: () => {
      stubBots([bot])
      stubMoveHostApi(bot)
      more?.()
      setBotSettingsPlace('panel', { botId: bot.id, page })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex h-[900px] flex-col bg-sidebar">
          <BotSettingsView bot={bot} host="panel" onExit={() => {}} onDeleted={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  })
}

export const computerMoveReady = defineFixture({
  ...moveFixture('computer', moveBot, () => {
    const compat = createCompatibleRuntimeStatusResponse('studio').result
    Reflect.set(window.api, 'runtimeEnvironments', {
      ...window.api.runtimeEnvironments,
      call: async (request: { method: string; params: Record<string, unknown> }) => {
        if (request.method === 'status.get') {
          return {
            ok: true,
            result: {
              ...compat,
              capabilities: [...(compat.capabilities ?? []), BOTS_MOVE_RUNTIME_CAPABILITY]
            }
          }
        }
        if (request.method === 'bots.move.state') {
          return {
            ok: true,
            result: {
              host: {
                installationId: 'inst-studio',
                computerName: 'Design studio Mac mini',
                accountUserId: 'acct-owner-1',
                platform: 'darwin',
                timezone: 'America/Los_Angeles'
              },
              entries: []
            }
          }
        }
        return window.api.runtime.call(request)
      }
    })
  }),
  store: {
    ...store,
    runtimeEnvironments: [studio],
    runtimeStatusByEnvironmentId: new Map([
      [
        'studio',
        runtimeEnvironmentStatusFromSnapshot({
          environmentId: 'studio',
          pairingRevision: 1,
          sequence: 1,
          checkedAt: now,
          verification: 'verified',
          transport: 'ready',
          status: {
            ...createCompatibleRuntimeStatusResponse('studio').result,
            capabilities: [
              ...(createCompatibleRuntimeStatusResponse('studio').result.capabilities ?? []),
              BOTS_MOVE_RUNTIME_CAPABILITY
            ]
          }
        })
      ]
    ])
  }
})

export const computerMoveUncertain = moveFixture('computer', {
  ...moveBot,
  paused: true,
  move: {
    phase: 'uncertain',
    moveId: '00000000-0000-4000-8000-000000000099',
    peerInstallationId: 'inst-studio',
    peerComputerName: 'Design studio Mac mini',
    sourceBotId: moveBot.id,
    destinationBotId: moveBot.id,
    sourceWasPaused: false,
    startedAt: now - 5_000,
    updatedAt: now
  }
})

export const computerMovedRetired = moveFixture('computer', {
  ...moveBot,
  paused: true,
  move: {
    phase: 'moved',
    moveId: '00000000-0000-4000-8000-000000000099',
    peerInstallationId: 'inst-studio',
    peerComputerName: 'Design studio Mac mini',
    sourceBotId: moveBot.id,
    destinationBotId: moveBot.id,
    sourceWasPaused: false,
    startedAt: now - 60_000,
    updatedAt: now - 10_000,
    completedAt: now - 10_000
  }
})

export const computerMovedHereChecklist = moveFixture('computer', {
  ...moveBot,
  move: {
    phase: 'moved-here',
    moveId: '00000000-0000-4000-8000-000000000099',
    peerInstallationId: 'inst-studio',
    peerComputerName: 'Owner MacBook',
    sourceBotId: moveBot.id,
    destinationBotId: moveBot.id,
    sourceWasPaused: false,
    startedAt: now - 60_000,
    updatedAt: now - 5_000,
    completedAt: now - 5_000,
    checklist: {
      items: [
        {
          kind: 'agent-sign-in',
          title: 'Verify claude sign-in on destination',
          detail: 'Local CLI sessions stay on each computer. Confirm you are signed in.',
          required: true
        },
        {
          kind: 'local-secrets',
          title: 'Re-enter local secrets and tool credentials',
          detail: 'Saved tokens and .orca tool credentials do not transfer across computers.',
          required: true
        },
        {
          kind: 'automations-disabled',
          title: 'Review and re-enable 2 automations',
          detail: 'Imported automations start disabled.',
          required: false
        }
      ],
      disabledAutomationCount: 2,
      disabledWithReason: [
        {
          id: 'auto-daily',
          name: 'Daily summary',
          reason: 'Imported disabled; enable manually when ready.'
        }
      ],
      workspacesNeedingRelink: []
    }
  }
})

export const rootMovedUncertain = moveFixture(null, {
  ...moveBot,
  paused: true,
  move: {
    phase: 'uncertain',
    moveId: '00000000-0000-4000-8000-000000000099',
    peerInstallationId: 'inst-studio',
    peerComputerName: 'Design studio Mac mini',
    sourceBotId: moveBot.id,
    destinationBotId: moveBot.id,
    sourceWasPaused: false,
    startedAt: now - 5_000,
    updatedAt: now
  }
})
