// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { NewTabAgentMenuRow } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { botHomeOffers } from '../../../../../shared/bots/settings/bot-agent-choices'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../../shared/bot-types'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { BotNewChatMenuItems } from './BotNewChatMenuItems'

const SETUP_ONLY: TuiAgent[] = [
  'grok',
  'omp',
  'pi',
  'antigravity',
  'hermes',
  'copilot',
  'opencode2',
  'kimi',
  'kiro',
  'aug',
  'goose',
  'kilo',
  'mimo-code',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy'
]
const rows: NewTabAgentMenuRow[] = [
  { kind: 'chat', agent: 'claude' },
  { kind: 'chat', agent: 'codex' },
  ...SETUP_ONLY.map((agent) => ({ kind: 'chat' as const, agent, setup: true as const })),
  { kind: 'chat-unavailable', agent: 'cursor', reason: 'not-on-host' }
]
const model: NewTabAgentMenuModel = {
  state: 'settled',
  rows,
  detection: {
    detectedIds: ['claude', 'codex', 'cursor'],
    isLoading: false,
    detectionFailed: false,
    isRefreshing: false,
    needsServerUpdate: false,
    refresh: async () => []
  }
}

function makeBot(): Bot {
  return {
    id: 'release-helper',
    name: 'Release helper',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'release-helper',
    folderWorkspaceId: 'fw-release-helper',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'release-helper-chat',
    createdAt: 0,
    updatedAt: 0
  }
}

describe('BotNewChatMenuItems New Home Chat entry', () => {
  let calls: { method: string; params?: unknown }[] = []

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    calls = []
    const runtimeCall = vi.fn(async (request: { method: string; params?: unknown }) => {
      calls.push({ method: request.method, params: request.params })
      if (request.method === 'bots.chat.reset') {
        return { ok: true, result: { sessionId: 'home-reset' } }
      }
      return { ok: true, result: {} }
    })
    vi.stubGlobal('api', {
      ...window.api,
      folderWorkspaces: { list: vi.fn(async () => []) },
      runtime: { ...window.api?.runtime, call: runtimeCall }
    })
  })

  afterEach(() => {
    cleanup()
    publishBots([])
    vi.unstubAllGlobals()
  })

  function renderMenu(settings: Parameters<typeof createGlobalSettingsFixture>[0]): void {
    useAppStore.setState({ settings: createGlobalSettingsFixture(settings) })
    const bot = makeBot()
    publishBots([bot])
    render(
      <ConfirmationDialogProvider>
        <div className="h-[460px] bg-background p-3">
          <DropdownMenu defaultOpen modal={false}>
            <DropdownMenuTrigger>New</DropdownMenuTrigger>
            <DropdownMenuContent align="start" style={{ width: 300 }}>
              <BotNewChatMenuItems
                bot={bot}
                offers={botHomeOffers(bot, model, null)}
                workspaceId={folderWorkspaceKey(bot.folderWorkspaceId)}
                model={model}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ConfirmationDialogProvider>
    )
  }

  it('keeps the menu side chats only while the setting is off', () => {
    renderMenu(createGlobalSettingsFixture({ botsEnabled: true }))
    expect(screen.queryByRole('menuitem', { name: /New Home Chat/ })).toBeNull()
    expect(
      screen.getByRole('menuitem', { name: /New chat with Release helper · Claude Code/ })
    ).toBeTruthy()
    expect(calls).toEqual([])
  })

  it('shows the entry once on, and confirms before the reset', async () => {
    renderMenu(createGlobalSettingsFixture({ botsEnabled: true, showNewHomeChatEntry: true }))
    fireEvent.click(screen.getByRole('menuitem', { name: /New Home Chat/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Start a new Home Chat?' })
    expect(calls).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'New Home Chat' }))
    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'bots.chat.reset',
        params: { botId: 'release-helper' }
      })
    )
  })

  it('starts the Home Chat without asking once Don’t ask again was ticked', async () => {
    renderMenu(
      createGlobalSettingsFixture({
        botsEnabled: true,
        showNewHomeChatEntry: true,
        skipNewHomeChatConfirm: true
      })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: /New Home Chat/ }))
    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'bots.chat.reset',
        params: { botId: 'release-helper' }
      })
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes the confirmation without touching the Home when cancelled', async () => {
    renderMenu(createGlobalSettingsFixture({ botsEnabled: true, showNewHomeChatEntry: true }))
    fireEvent.click(screen.getByRole('menuitem', { name: /New Home Chat/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Start a new Home Chat?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(calls).toEqual([])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
