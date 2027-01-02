import { useAppStore } from '@/store/index'
import { readLiveTerminalTabTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  insertText,
  pressDictationTerminalEnter
} from '@/components/dictation/dictation-insertion-target'
import { UNCOVERED_TERMINAL_LEAF_SELECTOR } from '@/lib/pane-manager/pane-focus/native-chat-covered-pane'
import { terminalPaneSendRefusal } from '@/lib/agent-session/messaging/running-agent-targets'
import {
  getActiveTerminalNoteTarget,
  type ActiveTerminalNoteTarget
} from '@/lib/agent-session/messaging/terminal/active-agent-note-target'
import { resolveTerminalTitleAgentType } from '#shared/agent-status/title/terminal-title-agent-type'
import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import { getUtf8ByteLength } from '#shared/text/utf8-byte-limits'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { resolveTerminalTabTitle } from '#shared/workspace-layout/tab-groups/tab-title-resolution'

const KEY_CODES = {
  Enter: 13,
  Escape: 27,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40
} as const

export type GamepadKey = keyof typeof KEY_CODES

export type GamepadTerminal = ActiveTerminalNoteTarget & {
  worktreeId: string
  leaf: HTMLElement
}

/** The terminal pane on screen, or null while a chat, an editor or a browser is there instead. */
export function getGamepadTerminal(): GamepadTerminal | null {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  if (!worktreeId || state.activeTabType !== 'terminal') {
    return null
  }
  const target = getActiveTerminalNoteTarget(state, worktreeId)
  const leaf = target
    ? document.querySelector<HTMLElement>(
        `[data-terminal-tab-id="${CSS.escape(target.tabId)}"] [data-leaf-id="${CSS.escape(target.leafId)}"]`
      )
    : null
  return target && leaf?.matches(UNCOVERED_TERMINAL_LEAF_SELECTOR) && leaf.checkVisibility()
    ? { ...target, worktreeId, leaf }
    : null
}

function agentState({ tabId, leafId }: GamepadTerminal): AgentStatusState | undefined {
  return useAppStore.getState().agentStatusByPaneKey.get(makePaneKey(tabId, leafId))?.state
}

/** An agent known to be idle or asking; Esc would interrupt any other one. */
export function isAgentAtRest(terminal: GamepadTerminal): boolean {
  const state = agentState(terminal)
  return state !== undefined && state !== 'working'
}

function tabOf({ worktreeId, tabId }: GamepadTerminal) {
  return useAppStore.getState().tabsByWorktree[worktreeId]?.find(({ id }) => id === tabId)
}

function liveTitle(terminal: GamepadTerminal): string {
  return readLiveTerminalTabTitle(terminal.tabId, tabOf(terminal)?.title ?? '')
}

export function runsAgent(terminal: GamepadTerminal): boolean {
  return (
    agentState(terminal) !== undefined ||
    resolveTerminalTitleAgentType(liveTitle(terminal)) !== null
  )
}

/** Typed text and Enter would answer the agent's question instead of prompting it. */
function mayBeAsking(terminal: GamepadTerminal): boolean {
  const state = agentState(terminal)
  return (
    state === 'blocked' ||
    state === 'waiting' ||
    terminalPaneSendRefusal(
      useAppStore.getState(),
      terminal.worktreeId,
      terminal.tabId,
      terminal.leafId
    ) !== undefined
  )
}

/** Goes through the pane on screen, as dictation does, so every host and agent takes it like typing. */
export async function typeIntoTerminal(
  terminal: GamepadTerminal,
  text: string,
  submit: boolean
): Promise<'typed' | 'agent-asks' | 'failed'> {
  if (mayBeAsking(terminal)) {
    return 'agent-asks'
  }
  const { tabId, leaf } = terminal
  const target = {
    kind: 'terminal',
    tabId,
    paneId: Number(leaf.dataset.paneId),
    pane: leaf
  } as const
  if (!(await insertText(text, target))) {
    return 'failed'
  }
  if (submit) {
    await pressDictationTerminalEnter(target, () => !mayBeAsking(terminal), getUtf8ByteLength(text))
  }
  return 'typed'
}

export function pressTerminalKey({ leaf }: GamepadTerminal, key: GamepadKey): void {
  const input = leaf.querySelector('.xterm-helper-textarea')
  const init = { key, code: key, keyCode: KEY_CODES[key], bubbles: true, cancelable: true }
  input?.dispatchEvent(new KeyboardEvent('keydown', init))
  input?.dispatchEvent(new KeyboardEvent('keyup', init))
}

/** Mouse-wheel notches: full-screen agents scroll their own history, and less than a row snaps back. */
export function scrollTerminal({ leaf }: GamepadTerminal, notches: number): void {
  const screen = leaf.querySelector('.xterm-screen')
  const box = screen?.getBoundingClientRect()
  if (!screen || !box) {
    return
  }
  const init = {
    deltaY: notches * 100,
    wheelDeltaY: notches * -120,
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    bubbles: true,
    cancelable: true
  }
  screen.dispatchEvent(new WheelEvent('wheel', init))
}

const NOTCHES_TO_END = 100_000
const AGENT_NOTCHES_TO_END = 100

export function scrollTerminalToEnd(terminal: GamepadTerminal): void {
  if (!terminal.leaf.querySelector('.enable-mouse-events')) {
    scrollTerminal(terminal, NOTCHES_TO_END)
    return
  }
  // An agent that tracks the mouse hears of each notch on its own.
  for (let notch = 0; notch < AGENT_NOTCHES_TO_END; notch += 1) {
    scrollTerminal(terminal, 1)
  }
}

/** The title its tab shows. */
export function terminalTitle(terminal: GamepadTerminal): string {
  const tab = tabOf(terminal)
  const title = liveTitle(terminal)
  const generated = useAppStore.getState().settings?.tabAutoGenerateTitle === true
  return tab ? resolveTerminalTabTitle({ ...tab, title }, generated, title) : ''
}
