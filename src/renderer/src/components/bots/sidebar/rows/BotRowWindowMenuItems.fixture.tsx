import { useAppStore } from '@/store'
import { FIXTURE_REPO, makeWorktree } from '../../../sidebar/worktree-card-slot-fixture-seeds'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Bot } from '#shared/bot-types'
import type { BotWindowClaim } from '#shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BotRowWindowMenuItems } from './BotRowWindowMenuItems'

const bot = (id: string, name: string): Bot =>
  makeTestBot({
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    chatSessionId: `chat-${id}`
  })

const triage = bot('triage', 'Triage bot')
const disk = bot('disk', 'Disk Space')
const release = bot('release', 'Release Notes')
const docs = bot('docs', 'Docs bot')
const security = bot('security', 'Security Audit')

const claimOf = (owner: Bot): BotWindowClaim => ({
  kind: 'bot',
  hostId: owner.hostId,
  homeWorkspaceKey: folderWorkspaceKey(owner.folderWorkspaceId),
  botId: owner.id
})

const homeOf = (owner: Bot) =>
  makeFolderWorkspace({
    id: owner.folderWorkspaceId,
    name: owner.name,
    folderPath: `/bots/${owner.id}`
  })

function seed(windowKey: string | null, extraInBotWindow: readonly Bot[] = []): void {
  publishBots([triage, disk, release, docs, security], {
    threadReplies: false,
    webhooks: undefined
  })
  Reflect.set(window.api, 'ownership', {
    ...window.api.ownership,
    windowKey: windowKey ?? undefined,
    windowKind: windowKey ? 'bot' : 'main'
  })
  Reflect.set(window.api, 'runtime', { ...window.api.runtime, call: async () => ({ ok: true }) })
  const botWindowBots = [disk, release, ...extraInBotWindow]
  setWindowOwnershipSnapshot(
    {
      claims: [
        { windowKey: 'win-bots', windowNumber: 2, claims: botWindowBots.map(claimOf) },
        { windowKey: 'win-docs', windowNumber: 3, claims: [claimOf(docs)] }
      ],
      ownerByWorkspace: {
        ...Object.fromEntries(
          botWindowBots.map((entry) => [
            `local|${folderWorkspaceKey(entry.folderWorkspaceId)}`,
            'win-bots'
          ])
        ),
        [`local|${folderWorkspaceKey(docs.folderWorkspaceId)}`]: 'win-docs'
      }
    },
    { hydrated: true }
  )
}

function Menu({
  owner,
  markerWindowKey = null
}: {
  owner: Bot
  markerWindowKey?: string | null
}): React.JSX.Element {
  return (
    <div className="h-64 p-3">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div data-fixture-row="" className="rounded-md border px-3 py-2 text-sm">
            {owner.name}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <BotRowWindowMenuItems
            bot={owner}
            home={homeOf(owner)}
            windowKey={markerWindowKey}
            offline={false}
          />
        </ContextMenuContent>
      </ContextMenu>
    </div>
  )
}

async function openMenu(frame: HTMLElement): Promise<void> {
  const row = frame.querySelector<HTMLElement>('[data-fixture-row]')
  const box = row?.getBoundingClientRect()
  row?.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      clientX: (box?.left ?? 0) + 40,
      clientY: (box?.top ?? 0) + 12
    })
  )
  await new Promise((resolve) => setTimeout(resolve, 100))
}

async function openMoveSubmenu(frame: HTMLElement): Promise<void> {
  await openMenu(frame)
  const subTrigger = document.querySelector<HTMLElement>('[data-slot="context-menu-sub-trigger"]')
  subTrigger?.dispatchEvent(
    new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })
  )
  subTrigger?.click()
  await new Promise((resolve) => setTimeout(resolve, 160))
}

export const fromMainWindow = defineFixture({
  width: 460,
  setup: () => seed(null),
  render: () => <Menu owner={triage} />,
  interact: openMoveSubmenu
})

export const fromBotWindow = defineFixture({
  width: 460,
  setup: () => seed('win-bots'),
  render: () => <Menu owner={disk} />,
  interact: openMoveSubmenu
})

export const markerInMain = defineFixture({
  width: 460,
  setup: () => seed(null),
  render: () => <Menu owner={disk} markerWindowKey="win-bots" />,
  interact: openMoveSubmenu
})

export const longListTruncation = defineFixture({
  width: 460,
  setup: () => seed(null, [security]),
  render: () => <Menu owner={triage} />,
  interact: openMoveSubmenu
})

export const withProject = defineFixture({
  width: 460,
  setup: () => {
    seed(null)
    useAppStore.setState({
      repos: [FIXTURE_REPO],
      projects: [
        {
          id: 'linked',
          displayName: 'Orca',
          badgeColor: FIXTURE_REPO.badgeColor,
          sourceRepoIds: [FIXTURE_REPO.id],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      worktreesByRepo: {
        [FIXTURE_REPO.id]: ['main', 'fix-login'].map((name) =>
          makeWorktree({ id: `${FIXTURE_REPO.id}::${name}`, name, agents: [] }, Date.now())
        )
      }
    })
  },
  render: () => <Menu owner={{ ...triage, projectId: 'linked' }} />,
  interact: openMenu
})
