import type { Terminal } from '@xterm/xterm'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

const SCAN_ROWS = 400
const MAX_PROMPT_ROWS = 40
const NEEDLE_CHARS = 24
const RETRY_MS = 250
const GIVE_UP_MS = 10_000
const HEX_COLOR = /^#[0-9a-f]{6}$/i

// Why: agents re-wrap the echo to the pane width, and CJK text breaks without spaces.
const compact = (text: string): string => text.replace(/\s+/g, '')

/** Bottom-most echo of a submitted prompt in `rows` (oldest first); the block ends at a blank row. */
export function findPromptEcho(
  rows: readonly string[],
  prompt: string
): { start: number; height: number } | null {
  const needle = compact(prompt).slice(0, NEEDLE_CHARS)
  if (!needle) {
    return null
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    // Join the next row so a needle that wraps across two rows still matches its first row.
    if (!compact(rows[i] + (rows[i + 1] ?? '')).includes(needle)) {
      continue
    }
    let height = 1
    while (height < MAX_PROMPT_ROWS && i + height < rows.length && rows[i + height].trim() !== '') {
      height++
    }
    return { start: i, height }
  }
  return null
}

function colorPromptEcho(terminal: Terminal, prompt: string, color: string): boolean {
  const buffer = terminal.buffer.active
  const first = Math.max(0, buffer.length - SCAN_ROWS)
  const rows: string[] = []
  for (let y = first; y < buffer.length; y++) {
    rows.push(buffer.getLine(y)?.translateToString(true) ?? '')
  }
  const echo = findPromptEcho(rows, prompt)
  if (!echo) {
    return false
  }
  const marker = terminal.registerMarker(first + echo.start - (buffer.baseY + buffer.cursorY))
  if (!marker) {
    return false
  }
  // Disposed with its marker when the row leaves scrollback or the terminal is disposed.
  terminal.registerDecoration({
    marker,
    width: terminal.cols,
    height: echo.height,
    foregroundColor: color,
    layer: 'top'
  })
  return true
}

function promptColor(): string | null {
  const color = useAppStore.getState().settings?.terminalUserPromptColor
  return color && HEX_COLOR.test(color) ? color : null
}

/** Colors the agent's echo of each prompt the user submits in this pane. */
export function installUserPromptHighlight(terminal: Terminal, paneKey: string): () => void {
  // The prompt already on the row at mount was submitted before this terminal existed.
  let lastPrompt = useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.prompt ?? ''
  let timer: ReturnType<typeof setTimeout> | null = null
  const stopRetry = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const attempt = (prompt: string, deadline: number): void => {
    timer = null
    const color = promptColor()
    if (!color || colorPromptEcho(terminal, prompt, color) || Date.now() >= deadline) {
      return
    }
    timer = setTimeout(() => attempt(prompt, deadline), RETRY_MS)
  }
  const unsubscribe = subscribeAppStoreKeys(['agentStatusByPaneKey'], () => {
    const prompt = useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.prompt ?? ''
    if (prompt === lastPrompt) {
      return
    }
    lastPrompt = prompt
    stopRetry()
    if (!prompt.trim() || !promptColor()) {
      return
    }
    // ponytail: the hook can land before the agent redraws; retry instead of tracking its renders.
    // A repeated identical prompt is not recolored, since the row's prompt does not change.
    const deadline = Date.now() + GIVE_UP_MS
    timer = setTimeout(() => attempt(prompt, deadline), RETRY_MS)
  })
  return () => {
    stopRetry()
    unsubscribe()
  }
}
