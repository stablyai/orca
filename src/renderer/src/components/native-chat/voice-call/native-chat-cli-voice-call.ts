import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { runNativeChatCliFork } from '../../tab-bar/session-actions/native-chat-cli-fork-run'
import type { NativeChatCliForkSubject } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-preparation'
import { resolveTabSessionHistorySubject } from '../../tab-bar/session-actions/tab-session-history-switch'
import { pasteAgentLaunchPromptOnceReady } from '@/lib/agent-session/launch/prompt/launch-agent-tab-prompt-paste'
import { sendRuntimePtyInput } from '@/runtime/hosted-terminals/input/runtime-terminal-input-send'
import {
  chatCallIdentityEnv,
  endChatCallIdentity,
  issueChatCallIdentity
} from './native-chat-call-identity'

const VOICE_CALL_COMMAND = '/voice call'
// Claude Code's call keys: ctrl+x then m mutes or unmutes.
const MUTE_KEYS = '\x18m'

export type NativeChatCliVoiceCallTarget = {
  tabId: string
  worktreeId: string
  sessionId: string
}

export type NativeChatCliVoiceCallPhase = 'connecting' | 'listening'

type CliCall = {
  phase: NativeChatCliVoiceCallPhase
  terminalTabId: string | null
  ended: boolean
  /** The token naming the call's chat, which ends with the call. */
  identity: string | null
  stopWatching: () => void
}

// Held outside the chat's components: showing the call's terminal remounts the chat, and the
// call must outlive that.
const calls = new Map<string, CliCall>()
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useNativeChatCliVoiceCallPhase(
  sessionId: string
): NativeChatCliVoiceCallPhase | null {
  return useSyncExternalStore(
    subscribe,
    () => calls.get(sessionId)?.phase ?? null,
    () => null
  )
}

function endCall(sessionId: string, call: CliCall): void {
  if (call.ended) {
    return
  }
  call.ended = true
  call.stopWatching()
  if (call.identity) {
    endChatCallIdentity(sessionId, call.identity)
  }
  if (calls.get(sessionId) === call) {
    calls.delete(sessionId)
    changed()
  }
}

/** Claude Code's own voice call runs only in its terminal UI: a copy of the chat runs it in a
 *  terminal tab of the chat's workspace, so the caller hears the same voice as `/voice call`
 *  while a bot's page keeps showing the chat. False when the chat cannot be opened in a terminal. */
export function startNativeChatCliVoiceCall(target: NativeChatCliVoiceCallTarget): boolean {
  const { sessionId } = target
  if (calls.has(sessionId)) {
    return true
  }
  const tab = { id: target.tabId, worktreeId: target.worktreeId }
  const subject = resolveTabSessionHistorySubject(useAppStore.getState(), {
    tab,
    nativeChat: { sessionId, agent: 'claude' }
  })
  if (subject?.kind !== 'chat') {
    return false
  }
  const call: CliCall = {
    phase: 'connecting',
    terminalTabId: null,
    ended: false,
    identity: null,
    stopWatching: () => {}
  }
  calls.set(sessionId, call)
  changed()
  void placeCall(target, subject, call)
  return true
}

async function placeCall(
  target: NativeChatCliVoiceCallTarget,
  subject: NativeChatCliForkSubject,
  call: CliCall
): Promise<void> {
  const { sessionId } = target
  const tab = { id: target.tabId, worktreeId: target.worktreeId }
  const identity = await issueChatCallIdentity(sessionId, subject.request.executionHostScope)
  if (call.ended) {
    if (identity) {
      endChatCallIdentity(sessionId, identity)
    }
    return
  }
  call.identity = identity
  await runNativeChatCliFork({
    subject,
    tab,
    agent: 'claude',
    ...(identity ? { launchEnv: chatCallIdentityEnv(identity) } : {}),
    onLaunched: (terminal) => {
      call.terminalTabId = terminal.tabId
      if (call.ended) {
        useAppStore.getState().closeTab(terminal.tabId, { reason: 'user' })
        return
      }
      // The call lasts as long as its terminal: closed elsewhere, the call is over.
      call.stopWatching = subscribeAppStoreKeys(['unifiedTabsByWorktree'], () => {
        const open = useAppStore
          .getState()
          .unifiedTabsByWorktree[terminal.worktreeId]?.some((entry) => entry.id === terminal.tabId)
        if (!open) {
          endCall(sessionId, call)
        }
      })
      void pasteAgentLaunchPromptOnceReady({
        worktreeId: terminal.worktreeId,
        tabId: terminal.tabId,
        agent: 'claude',
        content: VOICE_CALL_COMMAND,
        submit: true,
        prompt: VOICE_CALL_COMMAND
      }).then(({ delivered }) => {
        if (call.ended) {
          return
        }
        if (!delivered) {
          hangUpNativeChatCliVoiceCall(sessionId)
          return
        }
        // The terminal must be shown for its agent to start; once the call is placed it keeps
        // running behind, and the caller goes back to the chat.
        const state = useAppStore.getState()
        if (state.activeTabId === terminal.tabId) {
          state.activateTab(target.tabId)
        }
        call.phase = 'listening'
        changed()
      })
    },
    onComplete: () => {
      if (call.terminalTabId === null) {
        endCall(sessionId, call)
      }
    }
  })
}

export function hangUpNativeChatCliVoiceCall(sessionId: string): boolean {
  const call = calls.get(sessionId)
  if (!call) {
    return false
  }
  endCall(sessionId, call)
  if (call.terminalTabId) {
    useAppStore.getState().closeTab(call.terminalTabId, { reason: 'user' })
  }
  return true
}

export function toggleNativeChatCliVoiceCallMute(sessionId: string): void {
  const tabId = calls.get(sessionId)?.terminalTabId
  const ptyId = tabId ? useAppStore.getState().ptyIdsByTabId[tabId]?.[0] : null
  if (ptyId) {
    sendRuntimePtyInput(ptyId, MUTE_KEYS, 'driving')
  }
}
