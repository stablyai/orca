// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { useAppStore } from '@/store'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import { BotRow } from './BotRow'
import { BotSidebarRow } from './BotSidebarRow'

vi.mock('./team-share/BotTeamShareDialogHost', () => ({
  BotTeamShareDialogHost: ({ bot }: { bot: Bot }) => <div role="dialog">{bot.id}</div>
}))

const bot: Bot = {
  id: 'ada',
  name: 'Ada',
  hostId: 'local',
  folder: 'ada',
  folderWorkspaceId: 'fw-ada',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-ada',
  createdAt: 1,
  updatedAt: 1
}

let uninstall = (): void => {}

afterEach(() => {
  uninstall()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  useAppStore.setState({ unifiedTabsByWorktree: {}, structuredChatSleptAtByPaneKey: {} })
  Reflect.deleteProperty(window, 'api')
})

describe('BotRow context menu', () => {
  it('Share… opens the Share dialog for that row', async () => {
    const pending = (): Promise<never> => new Promise(() => {})
    Reflect.set(window, 'api', {
      sharedBotHosts: {
        list: async () => ({ hosts: [], sharing: true }),
        onChanged: () => () => {}
      },
      runtime: { call: pending }
    })
    await act(async () => {
      uninstall = installSharedBotHostCatalog()
    })
    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotRow
            bot={bot}
            home={makeFolderWorkspace({ id: 'fw-ada', folderPath: '/bots/ada' })}
            isActive={false}
            onOpen={() => {}}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.contextMenu(screen.getByText('Ada'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share…' }))
    expect(screen.getByRole('dialog').textContent).toBe('ada')
  })

  it('popped-out bot marker row is greyed out with no sleeping moon, and shows real sleep state once back in main', () => {
    const homeKey = folderWorkspaceKey('fw-ada')
    const home = makeFolderWorkspace({ id: 'fw-ada', folderPath: '/bots/ada' })
    const homePaneKey = chatPaneKey('chat-ada')
    const homeTab = makeUnifiedTab({
      id: structuredAgentSessionTabId('chat-ada'),
      entityId: 'chat-ada',
      worktreeId: homeKey,
      groupId: 'grp-ada',
      contentType: 'agent-session',
      agentSessionAgent: 'claude'
    })

    // While popped out, main holds no tabs for the bot home and ownership points to win-3.
    useAppStore.setState({ unifiedTabsByWorktree: {}, structuredChatSleptAtByPaneKey: {} })
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-3',
          windowNumber: 3,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              botId: 'ada',
              homeWorkspaceKey: homeKey
            }
          ]
        }
      ],
      ownerByWorkspace: { [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, homeKey)]: 'win-3' }
    })

    const { container, rerender } = render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotRow
            bot={bot}
            home={home}
            isActive={false}
            windowMarkerKey="win-3"
            onOpen={() => {}}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const markerSurface = container.querySelector('[data-bot-window-marker="win-3"]')
    expect(markerSurface).not.toBeNull()
    expect(markerSurface?.className).toContain('window-marker-row')
    expect(markerSurface?.className).not.toContain('border-dashed')
    expect(markerSurface?.className).not.toContain('opacity-60')
    expect(markerSurface?.querySelector('[data-window-marker-avatar]')).not.toBeNull()
    const markerLine = markerSurface?.querySelector('[data-window-marker-line]')
    expect(markerLine).not.toBeNull()
    const markerNote = markerLine?.querySelector('[data-window-marker-note]')
    expect(markerNote?.textContent).toBe('In another window')
    expect(markerNote?.className).toContain('italic')
    expect(container.querySelector('svg.lucide-moon')).toBeNull()
    const markerBadges = container.querySelectorAll('[data-window-marker-badge="win-3"]')
    expect(markerBadges).toHaveLength(1)
    const markerBadge = markerLine?.querySelector('[data-window-marker-badge="win-3"]')
    expect(markerBadge?.getAttribute('aria-label')).toBe('Popped out, click to show')
    expect(markerBadge?.querySelector('svg.lucide-square-arrow-out-up-right')).not.toBeNull()
    expect(markerBadge?.textContent).toBe('')

    // Once returned to main with its awake Home Chat tab drawn, row is crisp with no moon.
    act(() => {
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      useAppStore.setState({
        unifiedTabsByWorktree: { [homeKey]: [homeTab] },
        structuredChatSleptAtByPaneKey: { [homePaneKey]: null }
      })
    })
    rerender(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotRow bot={bot} home={home} isActive={false} windowMarkerKey={null} onOpen={() => {}} />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const returnedSurface = container.querySelector('[data-worktree-card-surface="true"]')
    expect(returnedSurface?.getAttribute('data-bot-window-marker')).toBeNull()
    expect(returnedSurface?.className).not.toContain('window-marker-row')
    expect(returnedSurface?.className).not.toContain('opacity-60')
    expect(returnedSurface?.className).not.toContain('border-dashed')
    expect(returnedSurface?.querySelector('[data-window-marker-line]')).toBeNull()
    expect(returnedSurface?.querySelector('[data-window-marker-avatar]')).toBeNull()
    expect(container.querySelector('svg.lucide-moon')).toBeNull()

    // A genuinely sleeping bot home in main still shows the moon badge.
    act(() => {
      useAppStore.setState({
        structuredChatSleptAtByPaneKey: { [homePaneKey]: 12345 }
      })
    })
    expect(container.querySelector('svg.lucide-moon')).not.toBeNull()
  })

  it('keeps a popped-out bot avatar status badge inside the greyed avatar wrapper', () => {
    const { container } = render(
      <TooltipProvider>
        <BotSidebarRow
          avatar={<span data-test-avatar="" />}
          name="Ada"
          windowMarkerKey="win-3"
          workspaceId={folderWorkspaceKey('fw-ada')}
          hostId={LOCAL_EXECUTION_HOST_ID}
          status="permission"
          isUnread={false}
          isActive={false}
          age={null}
          line={null}
          onOpen={() => {}}
          onRename={async () => {}}
          hoverDetails={() => null}
          menuItems={null}
          menuFooter={null}
        />
      </TooltipProvider>
    )
    const avatarWrapper = container.querySelector('[data-window-marker-avatar]')
    expect(avatarWrapper).not.toBeNull()
    expect(avatarWrapper?.querySelector('[data-test-avatar]')).not.toBeNull()
    expect(avatarWrapper?.querySelector('[data-worktree-card-status-slot]')).not.toBeNull()
  })
})
