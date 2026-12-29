import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { BOT_AGENTS, type Bot } from '../../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import TabBar from '../TabBar'

// A bot's home: the + menu leads with side-chat agents and searches them where other workspaces search agents.
const bot: Bot = {
  id: 'release-helper',
  name: 'Release helper',
  hostId: 'local',
  folder: 'release-helper',
  folderWorkspaceId: 'fw-release-helper',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: {
    needsPermission: true,
    taskComplete: true,
    couldNotFinish: true
  },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'release-helper-chat',
  createdAt: 0,
  updatedAt: 0
}
const longNameBot: Bot = {
  ...bot,
  name: 'Enterprise Release & Deployment Coordinator'
}
const WORKSPACE_ID = folderWorkspaceKey(bot.folderWorkspaceId)
const GROUP_ID = 'bot-home-group'

const TYPICAL_AGENTS = ['claude', 'codex', 'gemini', 'opencode'] as const
const ALL_AGENTS = [...BOT_AGENTS]

const noop = (): void => {}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250))

// This case's bot RPCs, so it checks only what its own Enter started; reset and rewired per case.
const sentRpcs: { method: string; params: unknown }[] = []
let runtimeBeforeCase: PropertyDescriptor | undefined

function recordBotRpcs(targetBot: Bot = bot): void {
  sentRpcs.length = 0
  // This computer runs agent chats, as the app's own host does.
  setLocalRuntimeCapabilitiesForTests([STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY])
  runtimeBeforeCase = Object.getOwnPropertyDescriptor(window.api, 'runtime')
  stubBots([targetBot], undefined, {
    results: { 'bots.session.start': { sessionId: 'side-chat' } },
    record: (call) => sentRpcs.push({ method: call.method, params: call.params })
  })
}

// Put back the bridge's own property as it was, so cases never stack stubs on each other.
function restoreRuntime(): void {
  if (runtimeBeforeCase) {
    Object.defineProperty(window.api, 'runtime', runtimeBeforeCase)
  } else {
    Reflect.deleteProperty(window.api, 'runtime')
  }
}

// The row's own label, without the icon or the detail after it.
function resultLabels(): string[] {
  return [...document.querySelectorAll('[role="listbox"] [role="option"]')].map(
    (row) => row.querySelector(':scope > span.font-medium')?.textContent ?? ''
  )
}

function expect(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`${message}; results: ${JSON.stringify(resultLabels())}`)
  }
}

async function waitForSearchInput(timeoutMs = 3000): Promise<HTMLInputElement | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')
    if (input) {
      return input
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return document.querySelector<HTMLInputElement>('input[role="combobox"]')
}

async function openMenuAndSearch(frame: HTMLElement, query: string): Promise<void> {
  const trigger = frame.querySelector<HTMLButtonElement>(
    '[data-contextual-tour-target="tab-create-menu"]'
  )
  trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  trigger?.click()
  const input = await waitForSearchInput()
  if (input && query) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await settle()
}

function searchCase(
  query: string,
  check: (frame: HTMLElement) => void | Promise<void>,
  options: {
    bot?: Bot
    agents?: readonly (typeof BOT_AGENTS)[number][]
    width?: number
    height?: number
  } = {}
) {
  const targetBot = options.bot ?? bot
  const agents = [...(options.agents ?? TYPICAL_AGENTS)]
  const width = options.width ?? 420
  const height = options.height ?? 420
  return defineFixture({
    width,
    store: {
      activeWorktreeId: WORKSPACE_ID,
      activeGroupIdByWorktree: { [WORKSPACE_ID]: GROUP_ID },
      folderWorkspaces: [
        makeFolderWorkspace({
          id: targetBot.folderWorkspaceId,
          projectGroupId: 'bots',
          name: targetBot.name,
          folderPath: `/home/me/.orca/bots/${targetBot.folder}`
        })
      ],
      detectedAgentIds: agents,
      localDetectedAgentIdsByContext: {
        host: agents,
        'host\u0000all-agents': agents
      },
      ensureDetectedAgents: async () => agents
    },
    setup: () => recordBotRpcs(targetBot),
    render: () => (
      <ConfirmationDialogProvider>
        <DndContext>
          <div className="@container/tab-strip bg-card" style={{ height }}>
            <div className="h-8">
              <TabBar
                tabs={[]}
                activeTabId={null}
                activeTabType="terminal"
                worktreeId={WORKSPACE_ID}
                groupId={GROUP_ID}
                groupActiveTabId={null}
                expandedPaneByTabId={{}}
                showAgentLaunchItems
                onActivate={noop}
                onClose={noop}
                onCloseOthers={noop}
                onCloseToRight={noop}
                onCloseToLeft={noop}
                onNewTerminalTab={noop}
                onNewBrowserTab={noop}
                onOpenEntry={async () => {}}
                onSetCustomTitle={noop}
                onSetTabColor={noop}
                onTogglePaneExpand={noop}
              />
            </div>
          </div>
        </DndContext>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      try {
        await openMenuAndSearch(frame, query)
        await check(frame)
      } finally {
        restoreRuntime()
      }
    }
  })
}

/** No query: side-chat agents lead first under "<bot> · Side chats", with no New Home Chat row. */
export const noQuery = searchCase('', () => {
  const items = [...document.querySelectorAll('[role="menuitem"]')].map(
    (item) => item.textContent?.trim() ?? ''
  )
  expect(
    items[0] === 'Claude Code' &&
      items.includes('Codex') &&
      !items.some((text) => text.includes('New Home Chat')),
    `An empty search leads with side-chat agents (items: ${JSON.stringify(items)})`
  )
})

/** Single agent configured. */
export const oneAgent = searchCase(
  '',
  () => {
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent?.trim() ?? ''
    )
    expect(items[0] === 'Claude Code', `Single agent leads (items: ${JSON.stringify(items)})`)
  },
  { agents: ['claude'] }
)

/** Every agent installed, a long bot name, a narrow window: unsearched it lists only the agents
 *  whose side chat can start now, as the + menu does. */
export const manyNarrowLong = searchCase(
  '',
  () => {
    const items = [...document.querySelectorAll('[role="menuitem"]')]
      .filter((item) => !item.hasAttribute('data-disabled'))
      .map((item) => item.textContent?.trim() ?? '')
    expect(
      items.includes('Claude Code') && items.includes('Codex'),
      `Startable side chats list (items: ${JSON.stringify(items)})`
    )
  },
  { bot: longNameBot, agents: ALL_AGENTS, width: 260, height: 480 }
)

/** "codex": the Codex side chat leads, ahead of file and web rows, no other chat shows, and Enter
 *  starts that side chat with the bot. */
export const codex = searchCase('codex', async () => {
  const labels = resultLabels()
  expect(labels[0] === 'Codex', 'The Codex side chat ranks first')
  expect(
    !labels.some((label) => label === 'New Home Chat' || label === 'Claude Code'),
    'No other chat matches "codex"'
  )
  expect(
    ![...document.querySelectorAll('[role="menuitem"]')].some(
      (item) => item.textContent?.trim() === 'Codex'
    ),
    'The unfiltered agent list hides while searching'
  )
  const before = sentRpcs.length
  document.querySelector<HTMLInputElement>('input[role="combobox"]')?.form?.requestSubmit()
  await settle()
  const starts = sentRpcs.slice(before).filter((rpc) => rpc.method === 'bots.session.start')
  const params = starts[0]?.params
  const startedCodex =
    typeof params === 'object' &&
    params !== null &&
    'botId' in params &&
    'agent' in params &&
    params.botId === bot.id &&
    params.agent === 'codex'
  expect(
    starts.length === 1 && startedCodex,
    `Enter starts one Codex side chat with ${bot.id} (sent ${JSON.stringify(sentRpcs.slice(before))})`
  )
})

/** "home": no Home Chat row exists in this menu's search. */
export const home = searchCase('home', () => {
  expect(!resultLabels().includes('New Home Chat'), 'New Home Chat is not offered in this menu')
})

/** A word no chat has: no agent rows at all. */
export const noChatMatch = searchCase('readme', () => {
  expect(
    !resultLabels().some((label) => ['Claude Code', 'Codex', 'Gemini', 'OpenCode'].includes(label)),
    'No side chat matches "readme"'
  )
})
