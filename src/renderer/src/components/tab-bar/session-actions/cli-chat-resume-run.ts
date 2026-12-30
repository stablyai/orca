import { captureStructuredLaunchSurfaceAddress } from '@/lib/agent-session/launch/structured-agent-session-launch-surface'
import { closeCliChatResumeTerminal, isCliChatResumeSplit } from './cli-chat-resume-close-terminal'
import {
  admitCliChatResumeClose,
  showCliChatResumeLaunchHolder,
  withoutJoiningLaunchHolder,
  type LaunchHeld
} from './cli-chat-resume-close-admission'
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'

import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { StructuredAgentSessionCreateGate } from '@/lib/agent-session/launch/structured-agent-session-launch-errors'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { supportsStructuredAgentSessionCliSource } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { CLI_CONVERSATION_ADOPTING_AGENTS } from '#shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { cliChatResumeTabColor, nameChatAfterCliConversation } from './cli-chat-resume-identity'
import {
  isCliChatResumePaneSettling,
  isCliChatResumeSourceCurrent,
  settleCliChatResumeSource,
  type CliChatResumeSource
} from './cli-chat-resume-source'
import {
  recoverMissingConversation,
  reportCliChatResumeFailure,
  reportCliChatResumeFailureInChat,
  reportCliChatResumeTerminalChanged
} from './cli-chat-resume-feedback'
import {
  cliChatResumeWords,
  moveCliChatResumeDraft,
  readyCliChatResumeTerminal,
  releaseCliChatResumeClose,
  returnCliChatResumeDraft
} from '../../terminal/tab-lifecycle/cli-chat-resume-unsent'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { adoptingAgentOnHost } from '@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch'
import { createListenerSet } from '#shared/collections/listener-set'

const pending = new Map<string, { controller: AbortController; source: CliChatResumeSource }>()
const listeners = createListenerSet()
const keyFor = (source: CliChatResumeSource) =>
  [
    source.executionHostId,
    CLI_CONVERSATION_ADOPTING_AGENTS[source.agent],
    source.providerSessionId
  ].join('\0')

export function useCliChatResumePending(source: CliChatResumeSource | null): boolean {
  return useSyncExternalStore(
    listeners.subscribe,
    () => !!source && (pending.has(keyFor(source)) || isCliChatResumePaneSettling(source)),
    () => false
  )
}

/** A newer continuation of this terminal tab answers the merged confirmation itself. */
function isSuperseded(controller: AbortController, source: CliChatResumeSource): boolean {
  return (
    controller.signal.aborted &&
    [...pending.values()].some(
      (other) =>
        other.controller !== controller &&
        other.source.tabId === source.tabId &&
        other.source.executionHostId === source.executionHostId
    )
  )
}

type ReadyTerminal = Awaited<ReturnType<typeof readyCliChatResumeTerminal>>

function createTerminalCloseGate(
  ready: () => Promise<ReadyTerminal>,
  release: (claimId: string) => void
) {
  let current: ReadyTerminal | undefined
  return {
    prepare: async (shouldReady: boolean): Promise<boolean> => {
      current = shouldReady ? await ready() : undefined
      return current !== null
    },
    mayClose: () => current?.mayClose() !== false,
    release,
    claim: async () => {
      while (current) {
        const id = createNonSecureContextUuid()
        let isHeld = false
        try {
          isHeld = await current.holds(id)
        } finally {
          if (!isHeld) {
            release(id)
          }
        }
        if (isHeld) {
          return { id, typed: current.typed, hostHolds: current.hostHolds }
        }
        current = await ready()
      }
      return null
    }
  }
}

export async function runCliChatResume(
  source: CliChatResumeSource,
  confirm: ConfirmationDialogContextValue | null,
  openOwner = false
): Promise<void> {
  let key = keyFor(source)
  if (pending.has(key) || isCliChatResumePaneSettling(source) || source.hostUpdateRequired) {
    return
  }
  const surfaceAddress = captureStructuredLaunchSurfaceAddress(source.workspaceId)
  const settled = await settleCliChatResumeSource(source, listeners.notify)
  if (!settled) {
    listeners.notify()
    return
  }
  source = settled
  key = keyFor(source)
  const target = structuredAgentSessionTargetForHost(source.executionHostId)
  if (pending.has(key) || source.hostUpdateRequired || !target) {
    listeners.notify()
    return
  }
  const controller = new AbortController()
  let closing = false
  let movedTo: string | undefined
  let closed = false
  // The chat that replaces a closing terminal opens first; closing it before the terminal goes cancels.
  let chatTabId: string | null = null
  let finished = false
  const dropChat = () => {
    const tabId = chatTabId
    // Cleared first: a chat this run closes is not the user cancelling.
    chatTabId = null
    if (tabId) {
      useAppStore.getState().closeUnifiedTab(tabId)
    }
  }
  const chatSessionId = () =>
    (useAppStore.getState().unifiedTabsByWorktree[source.workspaceId] ?? []).find(
      (tab) => tab.id === chatTabId
    )?.entityId
  const chatClosed = () => !!chatTabId && chatSessionId() === undefined
  const isCurrent = () => {
    if (controller.signal.aborted) {
      return false
    }
    if (closing) {
      return true
    }
    return !chatClosed() && isCliChatResumeSourceCurrent(source)
  }
  if (!isCurrent()) {
    listeners.notify()
    return
  }
  const release = () => {
    if (pending.get(key)?.controller === controller) {
      pending.delete(key)
      listeners.notify()
    }
  }
  pending.set(key, { controller, source })
  listeners.notify()
  const stopSource = useAppStore.subscribe(() => {
    if (!isCurrent()) {
      controller.abort()
      release()
    }
  })
  const startTimer = () =>
    setTimeout(() => controller.abort(new Error('Conversation preparation timed out.')), 30_000)
  let timer = startTimer()
  const askWithoutDeadline: ConfirmationDialogContextValue = async (options) => {
    clearTimeout(timer)
    const agreed = (await confirm?.(options)) ?? false
    timer = startTimer()
    return agreed
  }
  const words = cliChatResumeWords(source)
  // The chat's create waits for the terminal's proven exit; false abandons it, a refusal fails it.
  let releaseCreate: ((go: StructuredAgentSessionCreateGate) => void) | undefined
  let dispatched = false
  const handoff = () => {
    if (dispatched) {
      return true
    }
    if (!isCurrent()) {
      return false
    }
    dispatched = true
    stopSource()
    clearTimeout(timer)
    return true
  }
  try {
    const cliSourceSupported = await waitForPromiseWithSignal(
      supportsStructuredAgentSessionCliSource(target),
      controller.signal
    )
    if (!isCurrent()) {
      return
    }
    const agent = await waitForPromiseWithSignal(
      adoptingAgentOnHost(source.agent, source.workspaceId, source.executionHostId),
      controller.signal
    )
    if (!isCurrent()) {
      return
    }
    const close = await admitCliChatResumeClose(
      source,
      agent,
      target,
      openOwner,
      isCurrent,
      controller.signal
    )
    if (close === null) {
      return
    }
    const closes = close === 'close' || close === 'ask'
    const gate = createTerminalCloseGate(
      () =>
        readyCliChatResumeTerminal(source, target, askWithoutDeadline, words, controller.signal),
      (claimId) => releaseCliChatResumeClose(source, target, claimId)
    )
    if (!(await gate.prepare(close === 'close')) || !isCurrent()) {
      return
    }
    const verdict = adoptAgentSessionLaunchVerdict({
      route: 'structured-native-chat',
      requestId: createNonSecureContextUuid(),
      agent,
      worktreeId: source.workspaceId,
      executionHostId: source.executionHostId,
      resumeFrom: {
        providerSessionId: source.providerSessionId,
        // The host matches its own pane keys, not this client's mirrored ones.
        ...(!closes && cliSourceSupported
          ? {
              cliSource: {
                workspaceId: source.workspaceId,
                paneKey: toHostSessionPaneKey(source.paneKey)
              }
            }
          : {})
      }
    })
    const held: LaunchHeld = {}
    const plan = closes ? withoutJoiningLaunchHolder(verdict, source, agent, held) : verdict
    let tabOpened: ((tabId: string | null) => void) | undefined
    const chatOpened = new Promise<string | null>((resolve) => {
      tabOpened = resolve
    })
    const launch = beginStructuredAgentSessionProvisionalLaunch(
      closes
        ? {
            plan,
            hooks: {
              beforeCreate: handoff,
              createAfter: new Promise<StructuredAgentSessionCreateGate>((resolve) => {
                releaseCreate = resolve
              })
            },
            // The chat takes the terminal's place, shown before the terminal goes.
            afterTabId: source.tabId,
            // Asked before the close, leaving out the panes it stops.
            resumeWritersChecked: true,
            onTabOpenSettled: (tabId) => {
              if (finished && tabId && !closed) {
                // Its create was abandoned when the run ended without closing the terminal.
                useAppStore.getState().closeUnifiedTab(tabId)
                return
              }
              tabOpened?.(tabId)
            }
          }
        : {
            plan,
            hooks: { beforeCreate: handoff },
            deferPublication: true,
            // Captured at the click: the terminal stays, but its tab may move before the chat opens.
            target: { surfaceAddress }
          }
    )
    if (closes && launch) {
      chatTabId = await waitForPromiseWithSignal(chatOpened, controller.signal)
    }
    if (held.holder) {
      await showCliChatResumeLaunchHolder(held.holder, openOwner, target)
      return
    }
    if (!launch) {
      return
    }
    // A split's tab stays, and keeps its color.
    const tabColor = isCliChatResumeSplit(useAppStore.getState(), source)
      ? null
      : cliChatResumeTabColor(source)
    if (chatTabId) {
      if (!isCurrent()) {
        return
      }
      closed = await closeCliChatResumeTerminal(
        source,
        () => isCurrent() && gate.mayClose(),
        {
          claim: gate.claim,
          release: gate.release,
          prepared: () => clearTimeout(timer),
          closing: () => {
            closing = true
            // Before the terminal goes, since its pane's draft goes with it.
            movedTo = close === 'close' ? chatSessionId() : undefined
            if (movedTo) {
              moveCliChatResumeDraft(source, movedTo)
            }
          },
          reopened: () => {
            closing = false
            if (movedTo) {
              returnCliChatResumeDraft(source, movedTo)
            }
          },
          refused: () => {
            if (!isSuperseded(controller, source) && !chatClosed()) {
              reportCliChatResumeTerminalChanged(source)
            }
          }
        },
        controller.signal,
        close === 'close'
      )
      if (!closed) {
        return
      }
      // A replacement chat the user closed while the terminal stopped starts nothing.
      releaseCreate?.(!chatClosed())
    }
    // A chat that ended before its tab opened has no terminal to close; its failure is said here.
    const result = await waitForPromiseWithSignal(launch.settlement, controller.signal)
    if (result.kind === 'structured') {
      if (chatTabId && tabColor && !chatClosed()) {
        useAppStore.getState().setTabColor(chatTabId, tabColor, { recordInteraction: false })
      }
      await nameChatAfterCliConversation(source, target, result.sessionId)
      return
    }
    if (result.kind !== 'failed' || chatClosed()) {
      return
    }
    if (closed) {
      if (await recoverMissingConversation(result.error, source, chatTabId, target, dropChat)) {
        return
      }
      await reportCliChatResumeFailureInChat(
        result.error,
        source,
        chatSessionId(),
        target,
        dropChat
      )
      return
    }
    if (!result.notified && pending.get(key)?.controller === controller) {
      // Only a kept terminal whose agent the probe proved quit is safe for the menu to open the holder.
      await reportCliChatResumeFailure(source, result.error, openOwner || close === 'keep', target)
    }
  } catch (error) {
    if (closing && chatTabId && !chatClosed()) {
      // The terminal is gone, so the chat that took its place goes on; its create judges writers.
      releaseCreate?.(true)
    } else if (pending.get(key)?.controller === controller) {
      await reportCliChatResumeFailure(source, error, false, target, closing)
    }
  } finally {
    finished = true
    clearTimeout(timer)
    stopSource()
    if (!closing) {
      words.stay()
    }
    if (releaseCreate && !closed) {
      // Before the close the terminal stayed, so its replacement goes with nothing created.
      releaseCreate(false)
      if (!closing && !chatClosed()) {
        dropChat()
      }
    }
    release()
  }
}
