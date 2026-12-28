import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  captureRuntimeEnvironmentRequestRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { resolveHostSessionTabIdForWebSessionTab } from '@/runtime/web-session-tabs-sync/identity/tracking-mappings'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { redrawServerLayoutWorkspace } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { refreshLocalStructuredSessionWorktreeTabs } from '@/runtime/local-structured-session-tabs-sync/inventory-refresh'
import { withLocalSessionTabCloseOwner } from '@/runtime/web-session-tabs-sync/closing/local-session-tab-close-owner'
import {
  structuredAgentSessionFocusOwner,
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveStructuredSessionHostTabId } from '@/runtime/native-chat/tab-retirement/structured-agent-session-host-tab-retirement'
import { captureWorkspaceEmptiedReaction } from '@/lib/workspace/tabs/close/workspace-emptied-reaction'
import { stopStructuredAgentSessionSends } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { hostSnapshotAffirmsAgentSessions } from '../../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { isWebSessionTabsWorktreeRemovalFrame } from '@/runtime/web-session-tabs-sync/tracking/session-tabs-inventory-absence'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabCloseResult
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  captureThreadPane,
  resolveThreadTerminal,
  verifyThreadTerminal
} from './thread-terminal-target'
import type { PendingClose, SavedThread, SidebarThread } from './thread-record'

function waitForClose(open: () => boolean) {
  if (!open()) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    const finish = () => {
      unsubscribe()
      clearTimeout(timeout)
      resolve(!open())
    }
    const timeout = setTimeout(finish, 10000)
    const unsubscribe = subscribeAppStoreKeys(
      ['unifiedTabsByWorktree', 'tabsByWorktree', 'terminalLayoutsByTabId'],
      () => {
        if (!open()) {
          finish()
        }
      }
    )
  })
}

export type ThreadClose = {
  pending?: PendingClose
  check: () => void
  close: (assertCurrent: () => void) => Promise<boolean>
}

export async function prepareThreadClose(
  thread: SidebarThread,
  record: SavedThread
): Promise<ThreadClose> {
  const whenEmptied = captureWorkspaceEmptiedReaction(record.workspace)
  const plan = await planThreadClose(thread, record)
  return {
    ...plan,
    async close(assertCurrent) {
      const closed = await plan.close(assertCurrent)
      if (closed) {
        whenEmptied()
      }
      return closed
    }
  }
}

async function planThreadClose(thread: SidebarThread, record: SavedThread): Promise<ThreadClose> {
  const { host, workspace, chat, pendingClose } = record
  const target = chat
    ? structuredAgentSessionTargetForHost(host)
    : ipcOrRuntimeTargetForHostId(host)
  if (!target) {
    throw new Error('Unknown thread host')
  }
  const remote = target.kind === 'environment' ? target.environmentId : null
  const revision = remote ? captureRuntimeEnvironmentRequestRevision(remote) : undefined
  if (
    remote &&
    pendingClose &&
    resolveContinuedRuntimeEnvironmentRevision(remote, pendingClose.revision) !== revision
  ) {
    throw new Error('Thread host changed')
  }
  const options = { expectedEnvironmentPairingRevision: revision, timeoutMs: 15000 }
  const refresh = async () => {
    if (remote) {
      if (!redrawServerLayoutWorkspace(remote, workspace)) {
        await refreshWebRuntimeSessionTabsSnapshot(remote, workspace, {
          expectedEnvironmentPairingRevision: revision,
          acceptCurrentSnapshot: true,
          afterCurrentInFlight: true
        })
      }
    } else if (chat) {
      await refreshLocalStructuredSessionWorktreeTabs(workspace, { reacceptCurrentVersion: true })
    }
  }
  if (chat) {
    const { environmentId } = structuredAgentSessionFocusOwner(target)
    const tab = () => {
      const state = useAppStore.getState()
      return state.unifiedTabsByWorktree[workspace]?.find(
        (item) =>
          item.contentType === 'agent-session' &&
          item.entityId === chat &&
          structuredAgentSessionOwnerForTab(state, item) === host
      )
    }
    const hostTab = () => {
      const tabId = tab()?.id
      if (!tabId) {
        return undefined
      }
      const mapped = resolveHostSessionTabIdForWebSessionTab({
        environmentId,
        worktreeId: workspace,
        tabId
      })
      return resolveStructuredSessionHostTabId(chat, mapped ?? tabId)
    }
    const observed = hostTab()
    const prior = pendingClose?.kind === 'chat' ? pendingClose : undefined
    const tabId = prior ? prior.tabId : observed
    const check = () => {
      if (hostTab() !== observed || (observed && observed !== tabId)) {
        throw new Error('Thread tab changed')
      }
    }
    check()
    return {
      pending: { kind: 'chat', revision, tabId },
      check,
      async close(beforeSend) {
        if (
          remote &&
          !(await runtimeEnvironmentSupportsCapability(
            remote,
            STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
          ))
        ) {
          return false
        }
        // A reopened chat has the same session ID but a different host tab.
        let retired = false
        if (prior || (remote && !tabId)) {
          const snapshot = await callRuntimeRpc<RuntimeMobileSessionTabsResult>(
            target,
            'session.tabs.list',
            { worktree: toRuntimeWorktreeSelector(workspace) },
            options
          )
          check()
          if (
            snapshot.worktree !== workspace ||
            isWebSessionTabsWorktreeRemovalFrame(snapshot) ||
            !hostSnapshotAffirmsAgentSessions(snapshot)
          ) {
            return false
          }
          const listed = snapshot.tabs.filter(
            (item) => item.type === 'agent-session' && item.sessionId === chat
          )
          retired = !listed.length
          if (!retired && (!tabId || listed.length !== 1 || listed[0].id !== tabId)) {
            return false
          }
        }
        const send = () => {
          beforeSend()
          stopStructuredAgentSessionSends(chat)
        }
        if (tabId || retired) {
          const originalTab = tabId ?? resolveStructuredSessionHostTabId(chat)
          const closeTab = () =>
            callRuntimeRpc<RuntimeMobileSessionTabCloseResult>(
              target,
              'session.tabs.close',
              {
                worktree: toRuntimeWorktreeSelector(workspace),
                tabId: originalTab,
                reason: 'user',
                ...(retired ? { retiredChatSessionId: chat } : {})
              },
              { ...options, beforeSend: retired ? beforeSend : send }
            )
          const result = remote
            ? await closeTab()
            : await withLocalSessionTabCloseOwner(workspace, originalTab, closeTab)
          // A delegated or refused close can also return closed: true.
          if (
            result?.closed !== true ||
            result.retirementConfirmed !== true ||
            result.refused ||
            (retired && result.agentStopped !== true)
          ) {
            return false
          }
        } else {
          const result = await callRuntimeRpc(
            target,
            'agentSession.close',
            { sessionId: chat },
            { ...options, beforeSend: send }
          )
          if (result?.ok !== true) {
            return false
          }
        }
        await refresh()
        return waitForClose(() => !!tab())
      }
    }
  }

  const surface = thread.saved ? null : captureThreadPane(thread, record)
  const check = () => surface?.check()
  if (surface?.launch && !surface.original.ptyId && !remote && !pendingClose) {
    return {
      check,
      async close(beforeSend) {
        beforeSend()
        return surface.cancelLaunch() && waitForClose(surface.stillOpen)
      }
    }
  }
  const previous = pendingClose?.kind === 'terminal' ? pendingClose : null
  const terminal = surface
    ? await resolveThreadTerminal(surface, record, target, revision)
    : previous
  if (
    !terminal ||
    (previous &&
      (terminal.handle !== previous.handle ||
        terminal.ptyId !== previous.ptyId ||
        terminal.incarnationId !== previous.incarnationId))
  ) {
    throw new Error('Thread terminal changed')
  }
  return {
    pending: terminal,
    check,
    async close(beforeSend) {
      const status = previous
        ? await verifyThreadTerminal(target, record, terminal, revision)
        : 'live'
      if (status === 'unknown') {
        return false
      }
      if (status === 'live') {
        const result = await callRuntimeRpc(
          target,
          'terminal.close',
          { terminal: terminal.handle },
          { ...options, beforeSend }
        )
        const close = result?.close
        if (
          close?.handle !== terminal.handle ||
          close.ptyKilled !== true ||
          close.ptyStopVerdict ||
          close.pendingKillRecorded
        ) {
          return false
        }
      }
      await refresh()
      return !surface || waitForClose(surface.stillOpen)
    }
  }
}
