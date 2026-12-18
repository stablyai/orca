import { expect, it, vi } from 'vitest'
import { handleNativeChatWebLink } from '@/components/native-chat/links/actions/native-chat-web-link-actions'
import {
  registerHttpLinkStoreAccessor,
  registerWorkspaceHttpLinkBrowserOpener
} from '@/lib/browser/navigation/http-link-routing'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import {
  _resetLayoutFramePositionForTests,
  beginLayoutFramePositions,
  noteLayoutFramePosition
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { setFrameDrawnServerWorkspaces } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { applyLayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-commands'
import type { LayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../../../shared/workspace-layout/workspace-layout-model'
import { resolveWebRuntimeBrowserClientTargetGroup } from './web-runtime-browser-client-target-group'

const transport = vi.hoisted(() => ({ apply: vi.fn<(command: LayoutCommand) => unknown>() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, _method: string, params: { command: LayoutCommand }) =>
    transport.apply(params.command)
}))
vi.mock('../../web-session-tabs-sync/identity/web-runtime-session-environment', () => ({
  isWebRuntimeSessionActive: () => true
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => ({
    get: () => ({ status: { capabilities: ['browser.tab-create-target-group.v1'] } })
  })
}))

it.each(['room', 'agent-session'] as const)(
  'places a normally clicked %s chat link inside its new backend-owned split',
  async (kind) => {
    const worktreeId = 'workspace'
    const environmentId = `host-${kind}`
    const sourceGroupId = 'chat-group'
    const sourceTabId = 'chat-tab'
    const url = 'https://example.com/'
    const groups = [
      { id: sourceGroupId, worktreeId, tabOrder: [sourceTabId], activeTabId: sourceTabId }
    ]
    const groupLayout = { type: 'leaf', groupId: sourceGroupId } as const
    let model: WorkspaceLayoutModel = {
      hostId: 'local',
      records: {},
      legacy: { terminalRowOwners: {} },
      workspaces: {
        [worktreeId]: {
          worktreeId,
          groups,
          groupLayout,
          tabs: [
            {
              id: sourceTabId,
              entityId: 'chat',
              kind,
              createdAt: 1,
              customTitle: null,
              color: null
            }
          ]
        }
      }
    }
    function write(command: LayoutCommand) {
      const applied = applyLayoutCommand(model, command, {
        mintId: () => 'minted',
        mintLeafId: () => 'leaf',
        now: () => 2
      })
      if (!applied.ok) {
        return applied
      }
      model = applied.model
      return { ok: true, result: applied.result }
    }
    const splitWritten = Promise.withResolvers<void>()
    transport.apply.mockImplementation((command) => {
      const reply = write(command)
      splitWritten.resolve()
      return { ...reply, frameSeq: 1 }
    })
    beginLayoutFramePositions(environmentId)
    setFrameDrawnServerWorkspaces(environmentId, new Set([worktreeId]))
    const releaseRoute = provideServerLayoutApplyRoutes(environmentId, () => ({
      environmentId,
      holdsEmptyGroups: true,
      serverTabId: (id) => id,
      desktopTabId: (id) => id,
      redraw: () => {}
    }))
    const state = {
      settings: { openLinksInApp: true, openLinksInAppPlacement: 'split' as const },
      activeWorktreeId: worktreeId,
      activeGroupIdByWorktree: { [worktreeId]: sourceGroupId },
      groupsByWorktree: { [worktreeId]: groups },
      layoutByWorktree: { [worktreeId]: groupLayout },
      unifiedTabsByWorktree: {
        [worktreeId]: [
          { id: sourceTabId, entityId: 'chat', groupId: sourceGroupId, contentType: kind }
        ]
      },
      setActiveWorktree: () => {},
      createBrowserTab: () => undefined,
      createEmptySplitGroup: () => {
        write({
          type: 'createEmptyGroup',
          workspace: worktreeId,
          groupId: 'client-split',
          split: { besideGroupId: sourceGroupId, direction: 'right' }
        })
        return 'client-split'
      }
    }
    registerHttpLinkStoreAccessor(() => state)
    const opened = Promise.withResolvers<void>()
    registerWorkspaceHttpLinkBrowserOpener(async (request) => {
      try {
        const { targetGroupId } = await resolveWebRuntimeBrowserClientTargetGroup(
          state,
          request,
          environmentId
        )
        write({
          type: 'openBrowserTab',
          workspace: worktreeId,
          pageId: 'browser-page',
          groupId: targetGroupId
        })
        opened.resolve()
      } catch (error) {
        opened.reject(error)
      }
    })
    try {
      handleNativeChatWebLink(
        {
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          clientX: 1,
          clientY: 1,
          button: 0,
          preventDefault: () => {}
        },
        url,
        {
          worktreeId,
          sourceTabId,
          sourceOwner: { kind: 'runtime', runtimeEnvironmentId: environmentId },
          destinations: { primary: 'orca', alternate: 'system' },
          actionsEnabled: false,
          plainClickBehavior: 'open',
          restoreFocus: () => {},
          request: () => {}
        }
      )
      await Promise.race([splitWritten.promise, opened.promise])
      // Give the opener every chance to run early; only the held frame may release it.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(model.workspaces[worktreeId]?.browserTabs).toBeUndefined()
      noteLayoutFramePosition(1, environmentId)
      await opened.promise
      const layout = model.workspaces[worktreeId]!
      expect(layout.groups.map((group) => group.tabOrder)).toEqual([['chat-tab'], ['browser-page']])
    } finally {
      registerWorkspaceHttpLinkBrowserOpener(null)
      setFrameDrawnServerWorkspaces(environmentId, new Set())
      releaseRoute()
      _resetLayoutFramePositionForTests()
    }
  }
)
