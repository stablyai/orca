import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { runNativeChatCliFork } from '../../tab-bar/session-actions/native-chat-cli-fork-run'
import type { NativeChatCliForkSubject } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-preparation'
import { resolveTabSessionHistorySubject } from '../../tab-bar/session-actions/tab-session-history-switch'
import { pasteAgentLaunchPromptOnceReady } from '@/lib/agent-session/launch/prompt/launch-agent-tab-prompt-paste'
import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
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

/** Says the caller's greeting before the call's microphone opens; resolves once said or aborted. */
export type NativeChatCliVoiceCallGreeting = (signal: AbortSignal) => Promise<void>

type CliCall = {
  phase: NativeChatCliVoiceCallPhase
  muted: boolean
  /** True while the mute keys are on their way: what Claude Code does with them is not known yet. */
  mutePending: boolean
  terminalTabId: string | null
  ended: boolean
  /** The token naming the call's chat, which ends with the call. */
  identity: string | null
  /** Aborted when the call ends, which stops its greeting. */
  abort: AbortController
  stopWatching: () => void
}

// Held outside the chat's components: showing the call's terminal remounts the chat, and the
// call, its mute included, must outlive that.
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

export function useNativeChatCliVoiceCallMuted(sessionId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => calls.get(sessionId)?.muted ?? false,
    () => false
  )
}

/** True while a mute request is on its way to the terminal, which owns the microphone. */
export function useNativeChatCliVoiceCallMutePending(sessionId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => calls.get(sessionId)?.mutePending ?? false,
    () => false
  )
}

function endCall(sessionId: string, call: CliCall): void {
  if (call.ended) {
    return
  }
  call.ended = true
  call.abort.abort()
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
 *  while a bot's page keeps showing the chat. The copy must act as the chat, so only this host,
 *  which can name the chat to it, makes one. False when the chat cannot be called this way. */
export function startNativeChatCliVoiceCall(
  target: NativeChatCliVoiceCallTarget,
  greeting?: NativeChatCliVoiceCallGreeting
): boolean {
  const { sessionId } = target
  if (calls.has(sessionId)) {
    return true
  }
  const tab = { id: target.tabId, worktreeId: target.worktreeId }
  const subject = resolveTabSessionHistorySubject(useAppStore.getState(), {
    tab,
    nativeChat: { sessionId, agent: 'claude' }
  })
  if (
    subject?.kind !== 'chat' ||
    parseExecutionHostId(subject.request.executionHostScope)?.kind !== 'local'
  ) {
    return false
  }
  const call: CliCall = {
    phase: 'connecting',
    muted: false,
    mutePending: false,
    terminalTabId: null,
    ended: false,
    identity: null,
    abort: new AbortController(),
    stopWatching: () => {}
  }
  calls.set(sessionId, call)
  changed()
  // Said while the copy starts; its microphone opens only after.
  const greeted = greeting ? greeting(call.abort.signal).catch(() => undefined) : Promise.resolve()
  void placeCall(target, subject, call, greeted)
  return true
}

async function placeCall(
  target: NativeChatCliVoiceCallTarget,
  subject: NativeChatCliForkSubject,
  call: CliCall,
  greeted: Promise<void>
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
  if (!identity) {
    // Without it the copy would act as the owner's own terminal, not as the chat.
    toast.error(
      translate(
        'components.native-chat.voiceCall.identityRefused',
        "The call couldn't act as this chat, so it didn't start."
      )
    )
    endCall(sessionId, call)
    return
  }
  call.identity = identity
  await runNativeChatCliFork({
    subject,
    tab,
    agent: 'claude',
    confirm: null,
    launchEnv: chatCallIdentityEnv(identity),
    onLaunched: (terminal) => {
      call.terminalTabId = terminal.tabId
      if (call.ended) {
        useAppStore.getState().closeTab(terminal.tabId, { reason: 'user' })
        return
      }
      // The call lasts as long as its terminal: closed elsewhere, the call is over. A paired
      // runtime's terminal shows up here only after its launch returns.
      let seen = false
      const isOpen = () =>
        useAppStore
          .getState()
          .unifiedTabsByWorktree[terminal.worktreeId]?.some((entry) => entry.id === terminal.tabId)
      call.stopWatching = subscribeAppStoreKeys(['unifiedTabsByWorktree'], () => {
        const open = isOpen() === true
        seen ||= open
        if (seen && !open) {
          endCall(sessionId, call)
        }
      })
      seen = isOpen() === true
      void greeted
        .then(() =>
          call.ended
            ? { delivered: false }
            : pasteAgentLaunchPromptOnceReady({
                worktreeId: terminal.worktreeId,
                tabId: terminal.tabId,
                agent: 'claude',
                content: VOICE_CALL_COMMAND,
                submit: true,
                prompt: VOICE_CALL_COMMAND
              })
        )
        .then(({ delivered }) => {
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
    }
  })
  // No terminal: the copy failed, or another copy of this chat was already being made.
  if (call.terminalTabId === null) {
    endCall(sessionId, call)
  }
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

/** Mutes or unmutes the call's terminal; false when this chat has no terminal call. A call still
 *  connecting is left as it is: its terminal takes the mute keys only once the call is placed.
 *  Claude Code owns the microphone, so the shown state follows only a write the host accepted; a
 *  second toggle while one is on its way is ignored rather than sent twice. */
export function toggleNativeChatCliVoiceCallMute(sessionId: string): boolean {
  const call = calls.get(sessionId)
  if (!call) {
    return false
  }
  if (call.mutePending) {
    return true
  }
  const ptyId =
    call.phase === 'listening' && call.terminalTabId
      ? useAppStore.getState().ptyIdsByTabId[call.terminalTabId]?.[0]
      : null
  if (!ptyId) {
    return true
  }
  call.mutePending = true
  changed()
  void sendRuntimePtyInputVerified(ptyId, MUTE_KEYS, 'driving')
    .then((accepted) => {
      if (accepted && !call.ended) {
        call.muted = !call.muted
      }
    })
    .catch(() => undefined)
    .finally(() => {
      call.mutePending = false
      changed()
    })
  return true
}
