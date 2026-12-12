import {
  AGENT_DRAFT_PASTE_MAX_BYTES,
  iterateAgentDraftPasteContentChunks,
  measureSanitizedUtf8ByteLength
} from '../../../../shared/terminal/input/agent-draft-paste-chunks'
import { normalizeTerminalPasteLineEndings } from '../../../../shared/terminal/input/terminal-bracketed-paste-text'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { LaunchedAgentForeground } from '../../terminal/wait/launched-agent-foreground'
import type { RuntimeTerminalWaiterRegistry } from '../../terminal/wait/terminal-waiter-registry'
import { holdTerminalInputCustody } from '../../terminal/wait/terminal-input-custody'
import {
  runTerminalSendPluginHook,
  terminalSendHookApplies
} from '../../terminal/input/terminal-send-plugin-hook'
import type { WorktreeStartupDraftPaste } from './runtime-worktree-agent-startup'
import {
  waitForWorktreeStartupDraft,
  type StartupPromptDeliveryGuard,
  type WorktreeStartupReadinessHost
} from './runtime-worktree-startup-readiness'

const HOOK_SUBMIT_FOREGROUND_TIMEOUT_MS = 2_000

export type StartupDraftCustodyHost = {
  readiness: WorktreeStartupReadinessHost
  waiters: RuntimeTerminalWaiterRegistry
  readPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  lifecycleSignal: (ptyId: string) => AbortSignal
  isStopRequested: (ptyId: string) => boolean
  readForeground?: (ptyId: string, agent: TuiAgent) => Promise<LaunchedAgentForeground>
  assertRewrittenAllowed?: (text: string) => Promise<void>
}

async function confirmHookSubmitForeground(
  readForeground: StartupDraftCustodyHost['readForeground'],
  ptyId: string,
  agent: TuiAgent,
  signal: AbortSignal
): Promise<LaunchedAgentForeground> {
  if (!readForeground || signal.aborted) {
    return 'unknown'
  }
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => readForeground(ptyId, agent))
        .catch((): LaunchedAgentForeground => 'unknown'),
      new Promise<LaunchedAgentForeground>((resolve) => {
        onAbort = (): void => resolve('unknown')
        signal.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(() => resolve('unknown'), HOOK_SUBMIT_FOREGROUND_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    if (onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

/** The draft belongs to the process its handle named at capture: closing the window keeps it, a replacement never gets it. */
export function pasteStartupDraftInCustody(
  host: StartupDraftCustodyHost,
  handle: string,
  draft: WorktreeStartupDraftPaste,
  /** Hears when the draft never landed, so the user learns it was not sent. */
  onNotPasted?: () => void,
  guard: StartupPromptDeliveryGuard = {}
): void {
  if (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    measureSanitizedUtf8ByteLength(normalizeTerminalPasteLineEndings(draft.content), {
      stopAfterBytes: AGENT_DRAFT_PASTE_MAX_BYTES
    }).exceededLimit
  ) {
    onNotPasted?.()
    return
  }
  const ptyId = host.readiness.getPtyId(handle)
  const target = ptyId ? host.readPty(ptyId) : undefined
  if (!target) {
    console.warn('[worktree-create] agent did not become ready for draft paste')
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      onNotPasted?.()
    }
    return
  }
  void holdTerminalInputCustody(
    {
      handle,
      target,
      readTarget: () => host.readPty(target.ptyId),
      waiters: host.waiters,
      signal: host.lifecycleSignal(target.ptyId),
      outlivesRenderer: true
    },
    async ({ stop, assertLive, assertOriginal }) => {
      const readyPtyId = await waitForWorktreeStartupDraft(
        { ...host.readiness, getPtyId: () => target.ptyId },
        handle,
        draft.agent,
        {
          signal: guard.signal ? AbortSignal.any([stop.signal, guard.signal]) : stop.signal,
          afterSetup: true
        }
      )
      if (!readyPtyId) {
        assertLive()
        console.warn('[worktree-create] agent did not become ready for draft paste')
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          onNotPasted?.()
        }
        return
      }
      let finalText = draft.content
      let shouldSubmit = false
      if (
        terminalSendHookApplies(
          { text: draft.content, enter: false },
          { inputKind: 'launch', inputSource: 'programmatic' }
        )
      ) {
        const hooked = await runTerminalSendPluginHook(
          handle,
          { text: draft.content, enter: false },
          'launch',
          host.assertRewrittenAllowed ?? (async () => undefined)
        )
        finalText = hooked.text ?? ''
        shouldSubmit = hooked.enter === true
      }
      assertOriginal()
      if (host.isStopRequested(target.ptyId)) {
        throw new Error('terminal_not_writable')
      }
      if (shouldSubmit) {
        // Hook-added Enter turns a draft into command execution; require positive agent foreground proof.
        const foreground = await confirmHookSubmitForeground(
          host.readForeground,
          target.ptyId,
          draft.agent,
          stop.signal
        )
        assertOriginal()
        if (host.isStopRequested(target.ptyId)) {
          throw new Error('terminal_not_writable')
        }
        if (foreground === 'shell') {
          console.warn(
            '[worktree-create] refusing startup draft with hook-added Enter: shell replaced agent',
            { ptyId: target.ptyId, agent: draft.agent }
          )
          return
        }
        if (foreground !== 'agent') {
          console.warn(
            '[worktree-create] withholding hook-added Enter on startup draft: foreground agent not confirmed',
            { ptyId: target.ptyId, agent: draft.agent, foreground }
          )
          shouldSubmit = false
        }
      }
      // The agent took time to be ready: the request must still be live and its caller approving.
      guard.signal?.throwIfAborted()
      guard.assertBeforePromptWrite?.()
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        // As the window's own draft paste: neutralised ESC, CR line endings, written in chunks.
        if (finalText.length > 0) {
          for (const chunk of iterateAgentDraftPasteContentChunks(finalText)) {
            host.readiness.write(target.ptyId, chunk, 'launch')
          }
        }
        if (shouldSubmit) {
          host.readiness.write(target.ptyId, '\r', 'launch')
        }
      } else if (finalText.length > 0 || shouldSubmit) {
        const payload =
          finalText.length > 0 ? `\x1b[200~${finalText}\x1b[201~${shouldSubmit ? '\r' : ''}` : '\r'
        host.readiness.write(target.ptyId, payload, 'launch')
      }
    }
  ).catch((error) => {
    console.warn('[worktree-create] failed to paste startup draft:', error)
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      onNotPasted?.()
    }
  })
}
