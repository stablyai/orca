import type { RuntimeTerminalPromptSubmit } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import {
  isCodexPastedContentChipDraft,
  isCompleteAgentPromptDraft
} from '#shared/agent-launch/startup/agent-prompt-injection'
import { isClaudePastedTextChipDraft } from '#shared/agent-launch/startup/claude-pasted-text-chip'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'

const CLAUDE_AGENT_PROMPT_RENDER_TIMEOUT_MS = 8000

const CLAUDE_AGENT_PROMPT_RENDER_QUIET_MS = 1500

/** How long a composer must keep showing the whole paste before Enter, outlasting paste-burst windows. */
const AGENT_PROMPT_RENDER_DRAFT_SETTLE_MS = 300

// A native-cursor composer shows its cursor as it finishes a frame; quiet settle counts from it.
const CLAUDE_AGENT_PROMPT_RENDER_MARKER = '\x1b[?25h'

// Claude wraps its draft 4 columns inside the terminal: the `❯ ` prompt and a 2-column right
// margin (2.1.316 captures at 40 and 100 columns; 2.1.341 at 111).
const CLAUDE_COMPOSER_WRAP_INSET_COLUMNS = 4

type AgentPromptRenderWaitEnd = NonNullable<RuntimeTerminalPromptSubmit['renderWait']>

export type AgentPromptRenderGate = {
  arm: () => void
  wait: () => Promise<AgentPromptRenderWaitEnd>
  dispose: () => void
}

type AgentPromptRenderGateHost = {
  getPtyAgent(ptyId: string): TerminalAgent | null
  /** Settles once the screen model has caught up; nullish when the pane has no screen to read. */
  catchUpScreen(ptyId: string): Promise<object | null | undefined>
  readComposerTypedText(ptyId: string): string | null
  getTerminalSize(ptyId: string): { cols: number } | null | undefined
  subscribeToTerminalData(ptyId: string, listener: (data: string) => void): () => void
}

/** Holds Enter until the pasted prompt shows in the agent's composer; null for agents that need no wait. */
export function createAgentPromptRenderGate(
  host: AgentPromptRenderGateHost,
  ptyId: string,
  pasteIngestMs: number,
  prompt?: string,
  leadLine?: string
): AgentPromptRenderGate | null {
  const agent = host.getPtyAgent(ptyId)
  const isClaude = agent === 'claude' || agent === 'claude-agent-teams'
  if (!isClaude && agent !== 'codex') {
    return null
  }
  let armed = false
  let observedMarker = false
  let settled: AgentPromptRenderWaitEnd | null = null
  let ingested = pasteIngestMs <= 0
  // Arm and marker both set this cap; use an absolute deadline to avoid charging ingest twice.
  const ingestDeadlineAt = Date.now() + pasteIngestMs
  let markerCarry = ''
  let quietTimer: NodeJS.Timeout | null = null
  let hardTimer: NodeJS.Timeout | null = null
  let ingestTimer: NodeJS.Timeout | null = null
  let resolveRender!: (end: AgentPromptRenderWaitEnd) => void
  const rendered = new Promise<AgentPromptRenderWaitEnd>((resolve) => {
    resolveRender = resolve
  })

  const clearGateTimers = (): void => {
    if (quietTimer) {
      clearTimeout(quietTimer)
      quietTimer = null
    }
    if (hardTimer) {
      clearTimeout(hardTimer)
      hardTimer = null
    }
    if (ingestTimer) {
      clearTimeout(ingestTimer)
      ingestTimer = null
    }
    if (draftSettleTimer) {
      clearTimeout(draftSettleTimer)
      draftSettleTimer = null
    }
  }
  const finish = (end: AgentPromptRenderWaitEnd): void => {
    if (settled) {
      return
    }
    settled = end
    composerProof = false
    clearGateTimers()
    resolveRender(end)
  }
  const armQuietTimer = (): void => {
    // Quiet starts after complete ingestion; silence during paste cannot settle it.
    if (!ingested) {
      return
    }
    if (quietTimer) {
      clearTimeout(quietTimer)
    }
    quietTimer = setTimeout(() => finish('quiet'), CLAUDE_AGENT_PROMPT_RENDER_QUIET_MS)
  }
  const armHardTimer = (): void => {
    if (hardTimer) {
      clearTimeout(hardTimer)
    }
    hardTimer = setTimeout(
      () => finish('cap'),
      CLAUDE_AGENT_PROMPT_RENDER_TIMEOUT_MS + Math.max(0, ingestDeadlineAt - Date.now())
    )
  }
  // Child work can repaint forever; a composer that keeps showing exactly this paste proves it
  // landed. Only from an empty composer: text already there cannot be told from the new paste.
  let composerProof = false
  let draftRead: Promise<void> | null = null
  let draftMatchedAt: number | null = null
  let draftSettleTimer: NodeJS.Timeout | null = null
  // Why: a chunk landing mid-read can finish the paste's frame; read again once this read ends.
  let draftReread = false
  // Why no cursor-show: Claude's simulated caret (classic renderer) hides the native cursor, so
  // cursor-show may never come (#62583).
  const checkComposerDraft = (): void => {
    if (!composerProof || prompt === undefined || !ingested) {
      return
    }
    if (draftRead) {
      draftReread = true
      return
    }
    // The read waits for the screen model to catch up; typed text then excludes a dim suggestion.
    draftRead = host
      .catchUpScreen(ptyId)
      .then((screen) => {
        if (!composerProof) {
          return
        }
        const typed = screen ? host.readComposerTypedText(ptyId) : null
        const cols = host.getTerminalSize(ptyId)?.cols
        const wrapColumns = isClaude && cols ? cols - CLAUDE_COMPOSER_WRAP_INSET_COLUMNS : undefined
        if (
          !isCompleteAgentPromptDraft(typed, prompt, wrapColumns) &&
          !(isClaude
            ? isClaudePastedTextChipDraft(typed, prompt, leadLine)
            : isCodexPastedContentChipDraft(typed, prompt))
        ) {
          draftMatchedAt = null
          return
        }
        draftMatchedAt ??= Date.now()
        const settleLeftMs = draftMatchedAt + AGENT_PROMPT_RENDER_DRAFT_SETTLE_MS - Date.now()
        if (settleLeftMs <= 0) {
          finish('draft')
        } else if (!draftSettleTimer) {
          draftSettleTimer = setTimeout(() => {
            draftSettleTimer = null
            checkComposerDraft()
          }, settleLeftMs)
        }
      })
      .catch(() => undefined)
      .finally(() => {
        draftRead = null
        if (draftReread) {
          draftReread = false
          checkComposerDraft()
        }
      })
  }
  const armIngestTimer = (): void => {
    if (ingested || ingestTimer) {
      return
    }
    ingestTimer = setTimeout(
      () => {
        ingestTimer = null
        ingested = true
        if (observedMarker) {
          armQuietTimer()
        }
        checkComposerDraft()
      },
      Math.max(0, ingestDeadlineAt - Date.now())
    )
  }
  const unsubscribe = host.subscribeToTerminalData(ptyId, (data) => {
    if (!armed || settled) {
      return
    }
    if (!observedMarker) {
      const combined = markerCarry + data
      markerCarry = combined.slice(-(CLAUDE_AGENT_PROMPT_RENDER_MARKER.length - 1))
      observedMarker = combined.includes(CLAUDE_AGENT_PROMPT_RENDER_MARKER)
      if (observedMarker) {
        armHardTimer()
      }
    }
    if (observedMarker) {
      armQuietTimer()
    }
    checkComposerDraft()
  })
  return {
    arm: () => {
      armed = true
      composerProof = prompt !== undefined && host.readComposerTypedText(ptyId) === ''
      markerCarry = ''
      armIngestTimer()
      armHardTimer()
    },
    wait: () => (settled ? Promise.resolve(settled) : rendered),
    dispose: () => {
      composerProof = false
      unsubscribe()
      clearGateTimers()
    }
  }
}
