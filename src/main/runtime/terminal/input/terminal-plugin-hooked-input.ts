import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import {
  PluginHookDeniedError,
  pluginHookWanted
} from '../../../plugins/hooks/plugin-hook-dispatch'
import type { RuntimeTerminalWriteOptions } from './runtime-terminal-writer'
import { OrcaRuntimeWithControllerKnowsPtyIsLive } from './terminal-input-dispatch'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import {
  agentPromptHookApplies,
  runAgentPromptPluginHook,
  runTerminalSendPluginHook,
  terminalHookOrderKind,
  TerminalPluginHookOrder,
  terminalSendHookApplies
} from './terminal-send-plugin-hook'

type TerminalSendAction = { text?: string; enter?: boolean; interrupt?: boolean }

/** Text and prompts Orca writes to terminals pass plugin hooks first (`terminal.send`,
 *  `agent.prompt.before`), in order per terminal; with no plugin listing one, a write adds no
 *  await. */
export abstract class OrcaRuntimeWithPluginHookedTerminalInput extends OrcaRuntimeWithControllerKnowsPtyIsLive {
  protected readonly pluginHookOrder = new TerminalPluginHookOrder()

  async sendTerminal(
    handle: string,
    action: TerminalSendAction,
    options: RuntimeTerminalWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const hooked = terminalSendHookApplies(action, options)
    return this.pluginHookOrder.run(
      handle,
      terminalHookOrderKind(hooked, action, options),
      action,
      // Why recheck inputKind/bypass: it narrows the type; terminalSendHookApplies already refused them.
      (value) =>
        options.inputKind === 'query-reply' || options.bypassPluginHooks
          ? Promise.resolve(value)
          : runTerminalSendPluginHook(handle, value, options.inputKind, (text) =>
              this.assertRewrittenTerminalTextAllowed(text)
            ),
      (final) => this.sendTerminalAfterPluginHooks(handle, final, options)
    )
  }

  async sendTerminalAgentPrompt(
    handle: string,
    prompt: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const hooked = agentPromptHookApplies(options)
    return this.pluginHookOrder.run(
      handle,
      terminalHookOrderKind(hooked, {}, options),
      prompt,
      (value) => {
        const pty = this.getLivePtyForHandle(handle)?.pty
        // A window pane's handle has no runtime PTY of its own; its record still names both.
        const record = this.handles.get(handle)
        const bound = pty ?? this.ptysById.get(record?.ptyId ?? '')
        return runAgentPromptPluginHook(
          {
            handle,
            prompt: value,
            inputKind: options.inputKind,
            agent: pty?.foregroundAgent ?? pty?.launchAgent ?? null,
            // A workspace guessed from the cwd could name the wrong project.
            worktreeId: bound?.worktreeInferredFromCwd
              ? null
              : (bound?.worktreeId ?? record?.worktreeId ?? null)
          },
          (text) => this.assertRewrittenTerminalTextAllowed(text)
        )
      },
      // Why outside the order: a delivery may wait on a permission answer (`onPermission: 'wait'`).
      (final) => this.sendAgentPromptAfterPluginHooks(handle, final, options)
    )
  }

  /** Runs `terminal.send` once on a logical renderer launch draft before bracketed-paste framing/chunking and Enter. */
  async evaluateLaunchDraftPluginHook(
    ptyId: string,
    text: string,
    inputKind: TerminalInputKind,
    enter: boolean
  ): Promise<{ allowed: true; text: string; enter: boolean } | { allowed: false }> {
    if (inputKind === 'query-reply' || !text || !pluginHookWanted('terminal.send')) {
      return { allowed: true, text, enter }
    }
    const pty = this.ptysById.get(ptyId)
    const handle = pty ? this.issuePtyHandle(pty) : ptyId
    try {
      const action: TerminalSendAction = { text, enter }
      return await this.pluginHookOrder.run(
        handle,
        'hooked',
        action,
        (value) =>
          runTerminalSendPluginHook(handle, value, inputKind, (rewritten) =>
            this.assertRewrittenTerminalTextAllowed(rewritten)
          ),
        async (final) => ({
          allowed: true as const,
          text: final.text ?? text,
          enter: final.enter ?? enter
        })
      )
    } catch (error) {
      if (error instanceof PluginHookDeniedError) {
        return { allowed: false }
      }
      throw error
    }
  }

  /** The checks callers ran on the original text, run again on what a plugin wrote. */
  protected async assertRewrittenTerminalTextAllowed(text: string): Promise<void> {
    await assertLegacyAiVaultResumeCommandAllowed(text, () =>
      this.ensureStructuredAgentSessionHost()
    )
  }
}
