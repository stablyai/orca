import { AGENT_PROMPT_SUBMIT } from '#shared/agent-launch/startup/agent-prompt-injection'
import {
  AGENT_DRAFT_PASTE_MAX_BYTES,
  iterateAgentDraftPasteContentChunks,
  measureSanitizedUtf8ByteLength
} from '../../../../shared/terminal/input/agent-draft-paste-chunks'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  normalizeTerminalPasteLineEndings
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { LaunchedAgentForeground } from '../../terminal/wait/launched-agent-foreground-verdict'
import type { ExactAgentName } from '../../terminal/wait/launched-agent-foreground'
import {
  createLaunchedAgentWriteGuard,
  type LaunchedAgentWriteGuard,
  type LaunchedAgentWriteGuardRuntime
} from '../../terminal/wait/launched-agent-write-guard'
import { requiresVerifiedForegroundAgent } from '#shared/agent-status/process/agent-process-recognition'
import type { RuntimeTerminalWaiterRegistry } from '../../terminal/wait/terminal-waiter-registry'
import { holdTerminalInputCustody } from '../../terminal/wait/terminal-input-custody'
import {
  runTerminalSendPluginHook,
  terminalSendHookApplies
} from '../../terminal/input/terminal-send-plugin-hook'
import type { WorktreeStartupDraftPaste } from './runtime-worktree-agent-startup'
import {
  waitForWorktreeStartupDraft,
  type WorktreeStartupReadinessHost
} from './runtime-worktree-startup-readiness'

const HOOK_SUBMIT_FOREGROUND_TIMEOUT_MS = 2_000

function createStepDraftGuard(
  host: StartupDraftCustodyHost,
  agent: TuiAgent
): LaunchedAgentWriteGuard {
  const readForeground = host.readForeground
  if (!readForeground) {
    throw new Error('agent_not_in_foreground')
  }
  const runtime: LaunchedAgentWriteGuardRuntime = {
    parts: {
      agents: {
        readLaunchedAgentForeground: (ptyId, foregroundAgent, exact) =>
          foregroundAgent === null
            ? Promise.resolve('unknown')
            : readForeground(ptyId, foregroundAgent, exact),
        launchedAgentTerminalIdentity: (ptyId) => host.readPty(ptyId),
        launchedAgentHostProvesAgent: () => false,
        launchedAgentHostProvesShellAlone: () => false
      },
      output: {
        subscribeToTerminalData: (ptyId, listener) =>
          host.readiness.subscribeToData(ptyId, listener)
      }
    }
  }
  return createLaunchedAgentWriteGuard(runtime, agent, { unprovableHost: 'refuse' })
}

export type StartupDraftCustodyHost = {
  readiness: WorktreeStartupReadinessHost
  waiters: RuntimeTerminalWaiterRegistry
  readPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  lifecycleSignal: (ptyId: string) => AbortSignal
  isStopRequested: (ptyId: string) => boolean
  readForeground?: (
    ptyId: string,
    agent: TuiAgent,
    exact?: ExactAgentName
  ) => Promise<LaunchedAgentForeground>
  readSubmitInput?: (ptyId: string) => Promise<string>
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
  onNotPasted?: () => void
): void {
  if (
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

    onNotPasted?.()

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
        { signal: stop.signal, afterSetup: true }
      )
      if (!readyPtyId) {
        assertLive()
        console.warn('[worktree-create] agent did not become ready for draft paste')

        onNotPasted?.()

        return
      }
      const verifiedOnly = requiresVerifiedForegroundAgent(draft.agent)
      const stepGuard = verifiedOnly ? createStepDraftGuard(host, draft.agent) : null
      let pasteOpen = false
      const write = (data: string): void => {
        assertOriginal()
        if (host.isStopRequested(target.ptyId)) {
          throw new Error('terminal_not_writable')
        }
        host.readiness.write(target.ptyId, data, 'launch')
      }
      try {
        if (stepGuard) {
          // Pin the verified process at readiness before any delayed hook or write.
          await stepGuard.beforeWrite(target.ptyId)
        }
        let finalText = draft.content
        let shouldSubmit = false
        let submitInput = AGENT_PROMPT_SUBMIT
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
          submitInput = (await host.readSubmitInput?.(target.ptyId)) ?? AGENT_PROMPT_SUBMIT
          // Hook-added Enter turns a draft into command execution; require positive agent foreground proof.
          if (!stepGuard) {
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
        }

        // As the window's own draft paste: neutralised ESC, CR line endings, written in chunks.
        if (finalText.length > 0) {
          for (const chunk of iterateAgentDraftPasteContentChunks(finalText)) {
            if (stepGuard) {
              await stepGuard.beforeWrite(target.ptyId)
            }
            if (chunk === BRACKETED_PASTE_END) {
              pasteOpen = false
            }
            write(chunk)
            if (chunk === BRACKETED_PASTE_START) {
              pasteOpen = true
            }
          }
        }
        if (shouldSubmit) {
          if (stepGuard) {
            await stepGuard.beforeWrite(target.ptyId)
          }
          write(submitInput)
        }
      } finally {
        if (stepGuard && pasteOpen) {
          try {
            await stepGuard.beforeWrite(target.ptyId)
            write(BRACKETED_PASTE_END)
          } catch {
            // Never close a partial paste on a replacement process or mask the original failure.
          }
        }
        stepGuard?.dispose()
      }
    }
  ).catch((error) => {
    console.warn(
      '[worktree-create] failed to paste startup draft',
      ...(requiresVerifiedForegroundAgent(draft.agent) ? [] : [error])
    )

    onNotPasted?.()
  })
}
