import type { ReactElement, ReactNode } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'

const NOW = Date.now()

function makeBot(id: string, name: string, sidebarOrder: number): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder,
    createdAt: NOW - sidebarOrder * 60_000,
    updatedAt: NOW - sidebarOrder * 60_000
  }
}

const review = makeBot('review', 'Review', 0)
const docs = makeBot('docs', 'Docs', 1)
const ops = makeBot('ops', 'Ops', 2)
const inbox = makeBot('inbox', 'Inbox', 3)
const bots = [review, docs, ops, inbox]

function home(bot: Bot) {
  return makeFolderWorkspace({
    id: bot.folderWorkspaceId,
    name: bot.name,
    folderPath: `/home/me/.orca/bots/${bot.folder}`,
    lastActivityAt: bot.updatedAt
  })
}

const folders = {
  folders: [
    { id: 'work', name: 'Work', collapsed: false },
    { id: 'personal', name: 'Personal', collapsed: true }
  ],
  membership: {
    'local/review': 'work',
    'local/docs': 'work',
    'local/ops': 'personal'
  }
}

function installBotList(): void {
  const results: Record<string, unknown> = {
    'bots.list': { bots, waits: {} },
    'bots.groups.list': { groups: [] },
    'bots.chatTree': { chats: [], workspaceChats: {} },
    'bots.upNext.unseen': { unseen: {} },
    'bots.roster': { bots: bots.map((bot) => ({ id: bot.id, name: bot.name, specialty: '' })) }
  }
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async ({ method }: { method: string }) => ({
      ok: true,
      result: results[method] ?? {}
    })
  })
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  publishBotGroups([])
  publishBots(bots, { threadReplies: false, webhooks: undefined })
}

function frameOf(child: ReactNode): ReactElement {
  return (
    <ConfirmationDialogProvider>
      <div className="w-[280px] overflow-hidden rounded-lg border border-sidebar-border bg-worktree-sidebar text-sidebar-foreground">
        {child}
      </div>
    </ConfirmationDialogProvider>
  )
}

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve())
  })
}

function menuItem(label: string): HTMLElement | undefined {
  return [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes(label)
  )
}

export const arranged = defineFixture({
  width: 320,
  store: {
    folderWorkspaces: bots.map((bot) => home(bot)),
    botSidebarFolders: folders
  },
  setup: installBotList,
  render: () => frameOf(<SidebarBotsSection onOpenBot={() => {}} />)
})

export const renaming = defineFixture({
  width: 320,
  store: {
    folderWorkspaces: bots.map((bot) => home(bot)),
    botSidebarFolders: folders
  },
  setup: installBotList,
  interact: async (frame) => {
    const header = frame.querySelector<HTMLElement>('[data-bot-sidebar-folder-id="work"] button')
    header?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 48, clientY: 16 })
    )
    await nextFrame()
    await nextFrame()
    menuItem('Rename folder')?.click()
    await nextFrame()
  },
  render: () => frameOf(<SidebarBotsSection onOpenBot={() => {}} />)
})

export const moving = defineFixture({
  width: 320,
  store: {
    folderWorkspaces: bots.map((bot) => home(bot)),
    botSidebarFolders: folders
  },
  setup: installBotList,
  interact: async (frame) => {
    const card = frame.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/inbox"] [data-worktree-card-surface]'
    )
    card?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 24 })
    )
    await nextFrame()
    menuItem('Move to folder')?.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX: 48, clientY: 12 })
    )
    menuItem('Move to folder')?.click()
    await nextFrame()
  },
  render: () => frameOf(<SidebarBotsSection onOpenBot={() => {}} />)
})
