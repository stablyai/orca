import { botShareMemberOf } from '../../../../bots/team-share/bot-share-chats'
import { assertBotLinkOpenAuthority } from '../../../../bots/connectors/bot-link-open-authority'
import { nextExplicitPickSeq } from '../../../client/navigation/client-session-tab-selection'
import { resolveRuntimeNavigationTarget } from '#shared/remote-runtime/session-graph/runtime-navigation'
import { resolveChatTabActivation } from '../../../session-tabs/chat/agent-session-tab-identity'
import { commitLeafMoveAndRekey } from '../../../../ipc/pty/ipc/leaf-move'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { MovedPanePlacement } from '../../../session-tabs/layout/headless-pane-move-to-new-tab'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  assertProjectedSessionTabVisible,
  translateProjectedSessionTabMove
} from './session-tab-browser-placement-projection'
import { projectSessionTabsForClient } from './session-tabs-inventory'
import { resolveSessionTabTarget, type SessionTabTarget } from './session-tab-target'
import { stripAgentSenderAssociations } from './session-tabs-mobile-sender-budget'
import {
  BotLinkActivateTab,
  MovePaneToNewTab,
  MoveTab,
  SetTabProps,
  UpdatePaneLayout
} from '#shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../callers/rpc-method-callers'

export const SESSION_TAB_MUTATION_METHODS = [
  defineLayoutWriteMethod({
    name: 'session.tabs.activate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotLinkActivateTab,
    handler: async (params, context): Promise<RpcResultByMethod['session.tabs.activate']> => {
      const requestedAt = Date.now()
      const requestedSeq = nextExplicitPickSeq()
      const { runtime, clientKind, clientCapabilities } = context
      const tabTarget = await resolveSessionTabTarget(params, context)
      const botLinkTarget = params.botLinkTarget
      const inventory = await tabTarget.list()
      const tabId = resolveChatTabActivation(inventory.tabs, params.tabId)
      if (clientKind) {
        const visible = projectSessionTabsForClient(
          inventory,
          clientKind,
          clientCapabilities,
          runtime.parts.browser,
          tabTarget.watched
        )
        assertProjectedSessionTabVisible(visible, tabId)
      }
      const result = await runtime.parts.tabEdits.activateMobileSessionTab(
        params.worktree,
        tabId,
        params.leafId,
        {
          person: tabTarget.person,
          // Mobile tab switching never consumes sender metadata; list and subscribe own sender sync.
          ...(clientKind === 'mobile' ? { includeAgentSenders: false } : {}),
          ...(botLinkTarget
            ? {
                beforeActivate: (target: { sessionId?: string; worktreeId: string }) => {
                  if (
                    params.navigation !== 'caller' ||
                    !tabTarget.clientNavigationId ||
                    !target.sessionId
                  ) {
                    throw new Error('forbidden')
                  }
                  assertBotLinkOpenAuthority(runtime, botLinkTarget, {
                    sessionId: target.sessionId,
                    worktreeId: target.worktreeId
                  })
                }
              }
            : {}),
          notifyClients: params.notifyClients !== false,
          clientNavigationId: tabTarget.clientNavigationId,
          ...(params.intent ? { intent: params.intent } : {}),
          // Why: only the caller's own open of its own pane may name a conversation to resume.
          ...(params.resumeHint && !botLinkTarget && !tabTarget.watched
            ? {
                resumeHint: {
                  agent: params.resumeHint.agent,
                  providerSession: {
                    key: params.resumeHint.providerSession.key,
                    id: params.resumeHint.providerSession.id
                  }
                }
              }
            : {}),
          navigation: resolveRuntimeNavigationTarget({
            navigation: params.navigation,
            notifyClients: params.notifyClients,
            clientKind
          }),
          requestedAt,
          requestedSeq,
          ...(tabTarget.watched ? { watched: true } : {})
        }
      )
      const projected = projectSessionTabsForMutationClient(
        result,
        clientKind,
        clientCapabilities,
        runtime.parts.browser,
        tabTarget.watched
      )
      // One reply's answer, outside the projection: the fallback is never part of the tab snapshot.
      const reply = result.startupCwdFallback
        ? { ...projected, startupCwdFallback: result.startupCwdFallback }
        : projected
      return clientKind === 'mobile' ? stripAgentSenderAssociations(reply) : reply
    }
  }),
  defineLayoutWriteMethod({
    name: 'session.tabs.move',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace', member: true }
    },
    params: MoveTab,
    handler: async (params, context) => {
      const { runtime, clientCapabilities, clientKind } = context
      const tabTarget = await resolveSessionTabTarget(params, context)
      let translated: Parameters<typeof translateProjectedSessionTabMove>[2] = params
      if (clientKind) {
        const shown = await tabTarget.list()
        // A Member's own list may hold chats it does not show them, whose places the move keeps.
        const raw = botShareMemberOf(context)
          ? await runtime.parts.tabs.clientTabLists.readFor(shown.worktree, context.pairedDeviceId)
          : shown
        const projected = projectSessionTabsForClient(
          shown,
          clientKind,
          clientCapabilities,
          runtime.parts.browser,
          tabTarget.watched
        )
        translated = translateProjectedSessionTabMove(raw, projected, params)
      }
      const base = { tabId: translated.tabId, targetGroupId: translated.targetGroupId }
      if (translated.kind === 'reorder') {
        return runtime.parts.tabEdits.moveMobileSessionTab(tabTarget.selector, {
          ...base,
          kind: 'reorder',
          tabOrder: translated.tabOrder
        })
      }
      if (translated.kind === 'split') {
        return runtime.parts.tabEdits.moveMobileSessionTab(tabTarget.selector, {
          ...base,
          kind: 'split',
          splitDirection: translated.splitDirection
        })
      }
      return runtime.parts.tabEdits.moveMobileSessionTab(tabTarget.selector, {
        ...base,
        kind: 'move-to-group',
        index: translated.index
      })
    }
  }),
  defineLayoutWriteMethod({
    name: 'session.tabs.updatePaneLayout',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'refused',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace', member: true }
    },
    params: UpdatePaneLayout,
    handler: async (params, context) => {
      const { runtime, clientCapabilities, clientKind } = context
      const tabTarget = await resolveSessionTabTarget(params, context)
      await assertVisibleMutationTab(
        runtime,
        tabTarget,
        params.tabId,
        clientKind,
        clientCapabilities
      )
      return runtime.parts.tabEdits.updateMobileSessionPaneLayout(tabTarget.selector, {
        tabId: params.tabId,
        root: params.root,
        expandedLeafId: params.expandedLeafId ?? null,
        chatLeafId: params.chatLeafId,
        titlesByLeafId: params.titlesByLeafId,
        renamedLeafIds: params.renamedLeafIds
      })
    }
  }),
  defineLayoutWriteMethod({
    name: 'session.tabs.movePaneToNewTab',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'refused',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace' }
    },
    params: MovePaneToNewTab,
    handler: async (params, context) => {
      const { runtime, clientCapabilities, clientKind } = context
      const tabTarget = await resolveSessionTabTarget(params, context)
      await assertVisibleMutationTab(
        runtime,
        tabTarget,
        params.sourceTabId,
        clientKind,
        clientCapabilities
      )
      return runtime.parts.tabEdits.headlessPaneMoves.toNewTab(
        tabTarget.selector,
        {
          sourceTabId: params.sourceTabId,
          targetTabId: params.targetTabId,
          leafId: params.leafId
        },
        (move) =>
          commitLeafMoveAndRekey({ store: runtime.parts.host.requireStore(), runtime }, move),
        await resolveMovedPanePlacement(runtime, tabTarget, params, clientKind, clientCapabilities)
      )
    }
  }),
  defineLayoutWriteMethod({
    name: 'session.tabs.setTabProps',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'refused',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace', member: true }
    },
    params: SetTabProps,
    handler: async (params, context) => {
      const { runtime, clientCapabilities, clientKind } = context
      const tabTarget = await resolveSessionTabTarget(params, context)
      await assertVisibleMutationTab(
        runtime,
        tabTarget,
        params.tabId,
        clientKind,
        clientCapabilities
      )
      return runtime.parts.tabEdits.setMobileSessionTabProps(tabTarget.selector, {
        tabId: params.tabId,
        ...(params.color !== undefined ? { color: params.color } : {}),
        ...(params.isPinned !== undefined ? { isPinned: params.isPinned } : {}),
        ...(params.viewMode !== undefined ? { viewMode: params.viewMode } : {}),
        ...(params.customTitle !== undefined ? { customTitle: params.customTitle } : {})
      })
    }
  })
]

/**
 * The drop position in the host's own order: a client's index counts only the tabs it is shown, as
 * `session.tabs.move` translates it. A group the client cannot name leaves the tab appended.
 */
async function resolveMovedPanePlacement(
  runtime: OrcaRuntimeService,
  tabTarget: SessionTabTarget,
  params: { worktree: string; sourceTabId: string; targetGroupId?: string; index?: number },
  clientKind: 'mobile' | 'runtime' | undefined,
  clientCapabilities: Parameters<typeof projectSessionTabsForClient>[2]
): Promise<MovedPanePlacement | undefined> {
  const { targetGroupId, index } = params
  if (!targetGroupId) {
    return undefined
  }
  if (!clientKind || index === undefined) {
    return { targetGroupId, ...(index !== undefined ? { index } : {}) }
  }
  const raw = await tabTarget.list()
  try {
    // The new tab does not exist yet, so its source tab stands in for it; only the index is read.
    const translated = translateProjectedSessionTabMove(
      raw,
      projectSessionTabsForClient(
        raw,
        clientKind,
        clientCapabilities,
        runtime.parts.browser,
        tabTarget.watched
      ),
      { kind: 'move-to-group', tabId: params.sourceTabId, targetGroupId, index }
    )
    return translated.kind === 'move-to-group' && translated.index !== undefined
      ? { targetGroupId, index: translated.index }
      : { targetGroupId }
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === 'target_group_not_found' || error.message === 'invalid_tab_order')
    ) {
      return undefined
    }
    throw error
  }
}

const projectSessionTabsForMutationClient = projectSessionTabsForClient

async function assertVisibleMutationTab(
  runtime: OrcaRuntimeService,
  tabTarget: SessionTabTarget,
  tabId: string,
  clientKind: 'mobile' | 'runtime' | undefined,
  clientCapabilities: Parameters<typeof projectSessionTabsForClient>[2]
): Promise<void> {
  if (!clientKind) {
    return
  }
  const visible = projectSessionTabsForClient(
    await tabTarget.list(),
    clientKind,
    clientCapabilities,
    runtime.parts.browser,
    tabTarget.watched
  )
  assertProjectedSessionTabVisible(visible, tabId)
}
