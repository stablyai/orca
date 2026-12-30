import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { Bot } from '../../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../../shared/bots/core/bot.test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'
import { NativeChatBotUpdateFold } from './NativeChatBotUpdateFold'

const WORKSPACE = 'agent-message-fixture'
const VISUAL_OWNER = {
  target: { kind: 'local' as const },
  sessionId: 'fixture-session',
  worktreeId: WORKSPACE
}
const PAIRED_ENV_ID = 'env-studio-mac'
const PAIRED_HOST_ID = toRuntimeExecutionHostId(PAIRED_ENV_ID)
const PAIRED_INSTALL_ID = 'install-studio-mac'
const PIXEL_AVATAR_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAABE0lEQVR4nO3aQQ6CQAyFYU7n1gO4N/HC3oAbuNcLmKF97ZtS5iVdy/8JCTDDdr/trWcrLxCgukCA6gIBqgtOB/g8XoM5L2DczZNEAd7udEkIEK+PG0BAVnqcgQAY9bDBDeDVYwYfgF0PGBwAe8H3/fw7DIMVEOnGJJmAxHQXYxIAq7cYcgC8+hTDAYBdHzfggKz6QwMFkFs/NuCAaX9/5CQgAEY9fBKuC5h8/cBXkRvAq8dOggACCCCAAHMBbW5k7R8lrgxo8zjd/oXmyq+UuYbxUUKA9ssqbEOwfpmlxfaLu3bDWGL/BXvVShsccwzenvU2+XgGrGTVje5EQzBg+Y89vJL0w+mDp+oRoHoEqB4BqucHuxf183OD3zoAAAAASUVORK5CYII='

const pairedBots: Bot[] = [
  stampBotHost(
    PAIRED_HOST_ID,
    makeTestBot({
      id: 'bot-pixel',
      name: 'Pixel',
      folderWorkspaceId: 'folder:pixel',
      avatar: 'upload:c17650717d524a15'
    })
  ),
  stampBotHost(
    PAIRED_HOST_ID,
    makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      folderWorkspaceId: 'folder:scout',
      avatar: 'mascot:B1',
      avatarColor: '#146c54',
      avatarOutfit: 'detective'
    })
  )
]

function crossHostMailMessage(
  id: string,
  sender: { botId: string; name: string; botAvatar?: string },
  body: string
): NativeChatMessage & { from: AgentMessageSource } {
  const from: AgentMessageSource = {
    kind: 'agent',
    senders: [
      {
        party: {
          address: `bot:${sender.botId} on Studio Mac`,
          terminalHandle: null,
          orcaSessionId: null
        },
        name: sender.name,
        agent: 'claude',
        bot: true,
        botId: sender.botId,
        botHostId: PAIRED_INSTALL_ID,
        ...(sender.botAvatar ? { botAvatar: sender.botAvatar } : {}),
        host: 'Studio Mac'
      }
    ],
    orchestration: {
      message: 'mail-notice',
      mailbox: 'bot:local',
      dispatchId: null,
      messages: []
    }
  }
  return {
    id,
    role: 'user',
    source: 'transcript',
    blocks: [{ type: 'text', text: body }],
    timestamp: 1_800_000_000_000,
    from
  }
}

const pixelFoldMail = crossHostMailMessage(
  'cross-host-pixel-fold',
  { botId: 'bot-pixel', name: 'Pixel' },
  'Synced the latest design tokens from Studio Mac.'
)
const memoryUpdate: NativeChatMessage = {
  id: 'cross-host-memory',
  role: 'system',
  source: 'transcript',
  blocks: [
    {
      type: 'text',
      text: 'Memory updated',
      botMemoryUpdated: {
        botId: 'bot-local',
        added: ['Design tokens synced from Studio Mac'],
        removed: [],
        topics: [],
        otherChanges: 0
      }
    }
  ],
  timestamp: 1_800_000_001_000
}
const pixelExpandedMail = crossHostMailMessage(
  'cross-host-pixel-expanded',
  { botId: 'bot-pixel', name: 'Pixel' },
  'Build checks passed on Studio Mac and artifacts are ready for review.'
)
const scoutExpandedMail = crossHostMailMessage(
  'cross-host-scout-expanded',
  { botId: 'bot-scout', name: 'Scout', botAvatar: 'mascot:B1' },
  'Verified the release branch and tagged the candidate.'
)

const pairedRuntimeStatus = {
  runtimeId: 'rt-studio-mac',
  rendererGraphEpoch: 1,
  graphStatus: 'ready' as const,
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  runtimeProtocolVersion: 2,
  minCompatibleRuntimeClientVersion: 1,
  machineName: 'Studio Mac',
  hostDescriptor: { installationId: PAIRED_INSTALL_ID }
}

export const crossMachineBotMail = defineFixture({
  width: 520,
  store: {
    activeWorktreeId: WORKSPACE,
    activeWorkspaceExecutionHostId: 'local' as const,
    ownLineageInstallationId: 'install-local-fixture',
    runtimeStatusByEnvironmentId: new Map([
      [
        PAIRED_ENV_ID,
        {
          checkedAt: 1,
          status: pairedRuntimeStatus,
          snapshot: {
            environmentId: PAIRED_ENV_ID,
            pairingRevision: 1,
            sequence: 1,
            checkedAt: 1,
            verification: 'verified',
            transport: 'ready',
            status: pairedRuntimeStatus
          }
        }
      ]
    ])
  },
  setup: () => {
    const rpcCall = async (request: { method?: string; selector?: string }) => {
      if (request.method === 'bots.avatar.read') {
        return { id: 'fixture', ok: true as const, result: { png: PIXEL_AVATAR_PNG } }
      }
      if (request.method === 'bots.list') {
        const bots = request.selector === PAIRED_ENV_ID ? pairedBots : []
        return {
          id: 'fixture',
          ok: true as const,
          result: { bots, threadReplies: false, webhooks: false }
        }
      }
      if (request.method === 'status.get') {
        return { id: 'fixture', ok: true as const, result: pairedRuntimeStatus }
      }
      return {
        id: 'fixture',
        ok: false as const,
        error: { code: 'runtime_error', message: request.method ?? 'unknown' }
      }
    }
    const runtime: unknown = window.api.runtime
    Reflect.set(window.api, 'runtime', {
      ...(typeof runtime === 'object' ? runtime : {}),
      call: rpcCall
    })
    const runtimeEnvs: unknown = window.api.runtimeEnvironments
    Reflect.set(window.api, 'runtimeEnvironments', {
      ...(typeof runtimeEnvs === 'object' ? runtimeEnvs : {}),
      call: rpcCall
    })
    setBotHostListing({ hosts: [{ hostId: PAIRED_HOST_ID, state: 'live' }], updateNeeded: [] })
    publishBots(pairedBots, { threadReplies: false, webhooks: undefined }, PAIRED_HOST_ID)
  },
  render: () => {
    const runtimeContext = {
      worktreeId: WORKSPACE,
      worktreePath: null,
      target: { kind: 'local' as const }
    }
    return (
      <NativeChatVisualOwnerContext.Provider value={VISUAL_OWNER}>
        <div className="space-y-4 bg-chat-pane p-4">
          <NativeChatBotUpdateFold
            foldKey="cross-machine-fold"
            updates={[pixelFoldMail, memoryUpdate]}
            renderUpdate={(msg) =>
              msg.from ? (
                <NativeChatAgentMessageCard
                  message={msg}
                  from={msg.from}
                  runtimeContext={runtimeContext}
                  onRefolded={() => {}}
                />
              ) : null
            }
          />
          <NativeChatAgentMessageCard
            message={pixelExpandedMail}
            from={pixelExpandedMail.from}
            runtimeContext={runtimeContext}
            onRefolded={() => {}}
          />
          <NativeChatAgentMessageCard
            message={scoutExpandedMail}
            from={scoutExpandedMail.from}
            runtimeContext={runtimeContext}
            onRefolded={() => {}}
          />
        </div>
      </NativeChatVisualOwnerContext.Provider>
    )
  },
  interact: async (frame) => {
    const buttons = [...frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')]
    for (const button of buttons.slice(1)) {
      button.click()
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})
