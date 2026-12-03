import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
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

export type StartupDraftCustodyHost = {
  readiness: WorktreeStartupReadinessHost
  waiters: RuntimeTerminalWaiterRegistry
  readPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  lifecycleSignal: (ptyId: string) => AbortSignal
  isStopRequested: (ptyId: string) => boolean
  assertRewrittenAllowed?: (text: string) => Promise<void>
}

/** The draft belongs to the process its handle named at capture: closing the window keeps it, a replacement never gets it. */
export function pasteStartupDraftInCustody(
  host: StartupDraftCustodyHost,
  handle: string,
  draft: WorktreeStartupDraftPaste
): void {
  const ptyId = host.readiness.getPtyId(handle)
  const target = ptyId ? host.readPty(ptyId) : undefined
  if (!target) {
    console.warn('[worktree-create] agent did not become ready for draft paste')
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
      if (finalText.length > 0 || shouldSubmit) {
        const payload =
          finalText.length > 0 ? `\x1b[200~${finalText}\x1b[201~${shouldSubmit ? '\r' : ''}` : '\r'
        host.readiness.write(target.ptyId, payload, 'launch')
      }
    }
  ).catch((error) => console.warn('[worktree-create] failed to paste startup draft:', error))
}
