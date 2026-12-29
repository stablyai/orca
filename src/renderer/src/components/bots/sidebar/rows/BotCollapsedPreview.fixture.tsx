import { useLayoutEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { saveBotPins } from '../ordering/bot-pins'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { BotGroup } from '../../../../../../shared/bots/groups/bot-group'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { Bot } from '../../../../../../shared/bot-types'
import { mascotAvatar, type BotMascotId } from '../../../../../../shared/bot-avatar'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from '../SidebarBotsSection'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { SupportedUiLocale } from '../../../../../../shared/i18n/ui-locale'

function bot(
  id: string,
  name: string,
  mascot: BotMascotId,
  sidebarOrder?: number,
  createdAt = 1
): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    ...(sidebarOrder === undefined ? {} : { sidebarOrder }),
    createdAt,
    updatedAt: 1
  }
}

const BOTS = [
  bot('disk', 'Disk Space', 'D1', 0),
  bot('triage', 'Triage bot', 'K2', 1),
  bot('release', 'Release manager', 'H1', 2),
  bot('docs', 'Docs bot', 'B1', 3),
  bot('builder', 'Builder bot', 'F1', 4),
  bot('notes', 'Notes bot', 'J1', 5),
  bot('lint', 'Lint bot', 'M1', 6)
]

function chat(owner: Bot, state: AgentStatusEntry['state']): AgentStatusEntry {
  return {
    paneKey: chatPaneKey(`chat-${owner.id}`),
    worktreeId: folderWorkspaceKey(owner.folderWorkspaceId),
    agentType: 'claude',
    prompt: '',
    state,
    updatedAt: Date.now(),
    stateStartedAt: Date.now(),
    stateHistory: []
  }
}

/** The folded Bots header with room for all seven bots. */
export const foldedHeader = defineFixture({
  width: 280,
  store: {
    collapsedGroups: new Set(['bots']),
    folderWorkspaces: BOTS.map((owner) =>
      makeFolderWorkspace({
        id: owner.folderWorkspaceId,
        projectGroupId: 'bots',
        name: owner.name,
        folderPath: `/home/me/.orca/bots/${owner.folder}`,
        isUnread: owner.id === 'docs'
      })
    ),
    agentStatusByPaneKey: acceptedAgentStatuses(
      [chat(BOTS[1]!, 'waiting'), chat(BOTS[2]!, 'working')].map((entry) => [entry.paneKey, entry])
    )
  },
  setup: () => stubBots(BOTS),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col bg-worktree-sidebar pb-2 text-worktree-sidebar-foreground">
        <SidebarBotsSection onOpenBot={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
})

function localizedHeader(
  locale: SupportedUiLocale,
  width = 252,
  owners = BOTS,
  readAccessibleLabels = false
) {
  return defineFixture({
    ...foldedHeader,
    width,
    store: {
      ...foldedHeader.store,
      folderWorkspaces: owners.map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`
        })
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(
        owners.map((owner) => chat(owner, 'waiting')).map((entry) => [entry.paneKey, entry])
      )
    },
    setup: () => stubBots(owners),
    interact: async (frame) => {
      await setRendererUiLanguage(locale)
      if (readAccessibleLabels) {
        const readout = document.createElement('pre')
        readout.className = 'mt-2 whitespace-pre-wrap text-xs'
        readout.textContent = [...frame.querySelectorAll('[aria-label]')]
          .map((element) => element.getAttribute('aria-label'))
          .filter(Boolean)
          .join('\n')
        frame.append(readout)
      }
    }
  })
}

export const chineseHeader = localizedHeader('zh')
export const traditionalChineseHeader = localizedHeader('zh-Hant')
export const germanHeader = localizedHeader('de')
export const spanishHeader = localizedHeader('es')
export const frenchHeader = localizedHeader('fr')
export const japaneseHeader = localizedHeader('ja')
export const koreanHeader = localizedHeader('ko')
export const portugueseHeader = localizedHeader('pt')
export const russianHeader = localizedHeader('ru')
export const turkishHeader = localizedHeader('tr')
export const chineseNormalHeader = localizedHeader('zh', 352)
export const traditionalChineseNormalHeader = localizedHeader('zh-Hant', 352)
export const germanNormalHeader = localizedHeader('de', 352)
export const spanishNormalHeader = localizedHeader('es', 352)
export const frenchNormalHeader = localizedHeader('fr', 352)
export const japaneseNormalHeader = localizedHeader('ja', 352)
export const koreanNormalHeader = localizedHeader('ko', 352)
export const portugueseNormalHeader = localizedHeader('pt', 352)
export const russianNormalHeader = localizedHeader('ru', 352)
export const turkishNormalHeader = localizedHeader('tr', 352)
export const chineseOneBotLabel = localizedHeader('zh', 252, BOTS.slice(0, 1), true)
export const chineseOverflowBotLabel = localizedHeader('zh', 210, BOTS.slice(0, 6), true)

const HOMES = (owners: readonly Pick<Bot, 'folderWorkspaceId' | 'name' | 'folder'>[]) =>
  owners.map((owner) =>
    makeFolderWorkspace({
      id: owner.folderWorkspaceId,
      projectGroupId: 'bots',
      name: owner.name,
      folderPath: `/home/me/.orca/bots/${owner.folder}`
    })
  )

export const foldedEmptyHeader = defineFixture({
  ...foldedHeader,
  store: { collapsedGroups: new Set(['bots']) },
  setup: () => stubBots([])
})

export const foldedTwoBotsHeader = defineFixture({
  ...foldedHeader,
  store: { collapsedGroups: new Set(['bots']), folderWorkspaces: HOMES(BOTS.slice(0, 2)) },
  setup: () => stubBots(BOTS.slice(0, 2))
})

// Three bots a drag placed, then "New bot" and a group made after the drag.
const PLACED_AND_NEW = [...BOTS.slice(0, 3), bot('fresh', 'New bot', 'A1', undefined, 2)]
const NEW_GROUP: BotGroup = {
  id: 'crew',
  name: 'Release crew',
  hostId: 'local',
  revision: 1,
  folder: 'crew',
  folderWorkspaceId: 'fw-crew',
  createdAt: 3,
  members: BOTS.slice(1, 3).map((member) => ({ botId: member.id, sessionId: `chat-${member.id}` })),
  replyMode: { kind: 'all' }
}

/** A bot and a group made after the last drag sit on top, as a new workspace does in Manual sort. */
export const newBotOnTop = defineFixture({
  width: 280,
  store: { folderWorkspaces: HOMES([...PLACED_AND_NEW, NEW_GROUP]) },
  setup: () => {
    stubBots(PLACED_AND_NEW, undefined, {
      results: { 'bots.groups.list': { groups: [NEW_GROUP] } }
    })
    publishBots(PLACED_AND_NEW, { threadReplies: false, webhooks: undefined, waits: {} })
    publishBotGroups([NEW_GROUP])
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col bg-sidebar pb-2 text-sidebar-foreground">
        <SidebarBotsSection onOpenBot={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
})

/** The Bots + menu open: its rows are 28px, taller than other menus'. */
export const plusMenu = defineFixture({
  width: 320,
  store: { folderWorkspaces: HOMES(BOTS.slice(0, 3)) },
  setup: () => stubBots(BOTS.slice(0, 3)),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col bg-sidebar pb-2 text-sidebar-foreground">
        <SidebarBotsSection onOpenBot={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  ),
  interact: async () => {
    const trigger = document.querySelector('[data-bot-new-menu]')
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})

/** The folded Bots header with a bot avatar's right-click context menu open. */
export const foldedHeaderContextMenu = defineFixture({
  ...foldedHeader,
  width: 320,
  interact: async (frame) => {
    const face = frame.querySelector<HTMLButtonElement>('[data-bot-preview] button')
    if (!face) {
      return
    }
    const rect = face.getBoundingClientRect()
    face.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})

/** The expanded Bots list with a bot row's right-click context menu open. */
export const expandedRowContextMenu = defineFixture({
  ...foldedHeader,
  width: 320,
  store: {
    ...foldedHeader.store,
    collapsedGroups: new Set()
  },
  interact: async (frame) => {
    const row = frame.querySelector<HTMLElement>('[data-worktree-card-surface="true"]')
    if (!row) {
      return
    }
    const rect = row.getBoundingClientRect()
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})

/** New folder stays available when there are too few bots to start a group chat. */
export const plusMenuOneBot = defineFixture({
  ...plusMenu,
  store: { folderWorkspaces: HOMES(BOTS.slice(0, 1)) },
  setup: () => stubBots(BOTS.slice(0, 1))
})

const MASCOTS: BotMascotId[] = ['A1', 'B1', 'D1', 'F1', 'H1', 'J1', 'K2', 'M1']
const MANY_BOTS = Array.from({ length: 24 }, (_, index) =>
  bot(`many-${index}`, `Bot ${index + 1}`, MASCOTS[index % MASCOTS.length]!, index)
)

/** 24 folded bots in a narrow sidebar, half needing you: the edges page through the overflow. */
export const foldedManyNarrowHeader = defineFixture({
  ...foldedHeader,
  width: 220,
  store: {
    collapsedGroups: new Set(['bots']),
    folderWorkspaces: HOMES(MANY_BOTS),
    agentStatusByPaneKey: acceptedAgentStatuses(
      MANY_BOTS.filter((_, index) => index % 2 === 1)
        .map((owner) => chat(owner, 'waiting'))
        .map((entry) => [entry.paneKey, entry])
    )
  },
  setup: () => stubBots(MANY_BOTS)
})

/** 24 folded bots in a narrow sidebar with unread, attention, and working states across the overflow. */
export const foldedUnreadManyNarrowHeader = defineFixture({
  ...foldedHeader,
  width: 220,
  store: {
    collapsedGroups: new Set(['bots']),
    folderWorkspaces: MANY_BOTS.map((owner, index) =>
      makeFolderWorkspace({
        id: owner.folderWorkspaceId,
        projectGroupId: 'bots',
        name: owner.name,
        folderPath: `/home/me/.orca/bots/${owner.folder}`,
        isUnread: index >= 1 && index <= 10
      })
    ),
    agentStatusByPaneKey: acceptedAgentStatuses(
      [chat(MANY_BOTS[0]!, 'waiting'), chat(MANY_BOTS[11]!, 'working')].map((entry) => [
        entry.paneKey,
        entry
      ])
    )
  },
  setup: () => stubBots(MANY_BOTS)
})

/** Pins outlive a fixture, so these bots get ids no other fixture lists. */
function stubPinnedBots(owners: readonly Bot[], pinned: readonly Bot[]) {
  stubBots(owners.map((owner) => ({ ...owner, id: `pinned-${owner.id}` })))
  saveBotPins(() => ({ keys: pinned.map(({ id }) => `local/pinned-${id}`), folded: false }))
}

/** Two quiet pins, in pin order, follow the bots that need you and lead the unread and working ones. */
export const foldedPinnedHeader = defineFixture({
  ...foldedHeader,
  setup: () => stubPinnedBots(BOTS, [BOTS[6]!, BOTS[5]!])
})

/** The same pins with the list open, where they lead every other bot. */
export const expandedPinned = defineFixture({
  ...foldedPinnedHeader,
  store: { ...foldedHeader.store, collapsedGroups: new Set() }
})

/** Bots that need you fill a narrow header first, so its edge counts them with ten quiet pins behind. */
export const foldedManyPinnedNarrowHeader = defineFixture({
  ...foldedManyNarrowHeader,
  setup: () =>
    stubPinnedBots(MANY_BOTS, MANY_BOTS.filter((_, index) => index % 2 === 0).slice(0, 10))
})

function SeededFolderList() {
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const key = 'orca.botSidebarFolders.v1'
    const previous = localStorage.getItem(key)
    const folder = (
      name: string,
      icon: unknown,
      ids: string[],
      folded: boolean,
      color?: string
    ) => ({
      id: name,
      name,
      icon,
      color,
      folded,
      keys: ids.map((id) => `local/${id}`)
    })
    localStorage.setItem(
      key,
      JSON.stringify({
        folders: [
          folder('Growth', 'Megaphone', ['disk', 'triage'], false, '#f97316'),
          folder('Engineering', { type: 'letters', text: 'EN' }, ['release'], false, '#3b82f6'),
          folder('Trips', { type: 'emoji', emoji: '🌴' }, ['docs'], true),
          folder('Everything else', 'Layers', ['builder', NEW_GROUP.id], true)
        ],
        loose: []
      })
    )
    const restore = () => {
      if (previous === null) {
        localStorage.removeItem(key)
      } else {
        localStorage.setItem(key, previous)
      }
    }
    window.addEventListener('pagehide', restore)
    setReady(true)
    return () => {
      window.removeEventListener('pagehide', restore)
      restore()
    }
  }, [])
  return ready ? foldedHeader.render() : null
}

/** Bots filed in folders, one per icon kind. */
export const inFolders = defineFixture({
  ...foldedHeader,
  store: {
    ...foldedHeader.store,
    collapsedGroups: new Set(),
    activeWorktreeId: folderWorkspaceKey('fw-triage'),
    activeWorkspaceKey: folderWorkspaceKey('fw-triage'),
    folderWorkspaces: [...(foldedHeader.store?.folderWorkspaces ?? []), ...HOMES([NEW_GROUP])]
  },
  setup: () => {
    stubBots(BOTS, undefined, { results: { 'bots.groups.list': { groups: [NEW_GROUP] } } })
    publishBotGroups([NEW_GROUP])
  },
  render: () => <SeededFolderList />
})

// Only bots have shortcuts, so the first face can be well beyond the virtualized rows.
const rooms = Array.from({ length: 18 }, (_, i) => ({
  ...NEW_GROUP,
  id: `room-${i}`,
  name: `Room ${i}`,
  folder: `room-${i}`,
  folderWorkspaceId: `fw-room-${i}`
}))

function AvatarRevealSidebar() {
  const workspace = useAppStoreKey('activeWorkspaceKey')
  return (
    <ConfirmationDialogProvider>
      <output>{workspace}</output>
      <div className="flex h-56 flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
        <SidebarBotsSection onOpenBot={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
}

export const distantAvatar = defineFixture({
  width: 320,
  store: {
    activeWorktreeId: folderWorkspaceKey('fw-disk'),
    activeWorkspaceKey: folderWorkspaceKey('fw-disk'),
    folderWorkspaces: HOMES([...BOTS.slice(0, 3), ...rooms])
  },
  setup: () => {
    stubBots(BOTS.slice(0, 3), undefined, { results: { 'bots.groups.list': { groups: rooms } } })
    publishBotGroups(rooms)
  },
  render: () => <AvatarRevealSidebar />
})
