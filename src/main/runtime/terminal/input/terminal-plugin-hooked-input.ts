import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalHandleRecord } from '../identity/terminal-handle-records'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import type { RuntimeTerminalWriteOptions } from './runtime-terminal-writer'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import {
  PluginHookDeniedError,
  pluginHookWanted
} from '../../../plugins/hooks/plugin-hook-dispatch'
import {
  agentPromptHookApplies,
  runAgentPromptPluginHook,
  runTerminalSendPluginHook,
  terminalHookOrderKind,
  TerminalPluginHookOrder,
  terminalSendHookApplies
} from './terminal-send-plugin-hook'
import type { TerminalResumeScopes } from './terminal-resume-scopes'

type TerminalSendAction = { text?: string; enter?: boolean; interrupt?: boolean }

export type PluginHookedTerminalInputHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLivePty(handle: string): RuntimePtyWorktreeRecord | undefined
  getPtyId(handle: string): string | undefined
  getHandleRecord(handle: string): Pick<TerminalHandleRecord, 'ptyId' | 'worktreeId'> | undefined
  issueHandle(pty: RuntimePtyWorktreeRecord): string
  /** Writes the text once plugin hooks decided. */
  send(
    handle: string,
    action: TerminalSendAction,
    options: RuntimeTerminalWriteOptions
  ): Promise<RuntimeTerminalSend>
  sendAgentPrompt(
    handle: string,
    prompt: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<RuntimeTerminalSend>
}

/** Text and prompts Orca writes to terminals pass plugin hooks first (`terminal.send`,
 *  `agent.prompt.before`), in order per terminal; with no plugin listing one, a write adds no
 *  await. */
export class PluginHookedTerminalInput {
  private readonly order = new TerminalPluginHookOrder()

  constructor(
    private readonly host: PluginHookedTerminalInputHost,
    private readonly resumeScopes: TerminalResumeScopes
  ) {}

  async send(
    handle: string,
    action: TerminalSendAction,
    options: RuntimeTerminalWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const hooked = terminalSendHookApplies(action, options)
    return this.order.run(
      handle,
      terminalHookOrderKind(hooked, action, options),
      action,
      // Why recheck inputKind/bypass: it narrows the type; terminalSendHookApplies already refused them.
      (value) =>
        options.inputKind === 'query-reply' || options.bypassPluginHooks
          ? Promise.resolve(value)
          : runTerminalSendPluginHook(handle, value, options.inputKind, (text) =>
              this.resumeScopes.assertRewrittenTextAllowed(text, this.host.getPtyId(handle))
            ),
      (final) => this.host.send(handle, final, options)
    )
  }

  async sendAgentPrompt(
    handle: string,
    prompt: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const hooked = agentPromptHookApplies(options)
    return this.order.run(
      handle,
      terminalHookOrderKind(hooked, {}, options),
      prompt,
      (value) => {
        const pty = this.host.getLivePty(handle)
        // A window pane's handle has no runtime PTY of its own; its record still names both.
        const record = this.host.getHandleRecord(handle)
        const bound = pty ?? this.host.getPty(record?.ptyId ?? '')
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
          (text) => this.resumeScopes.assertRewrittenTextAllowed(text, this.host.getPtyId(handle))
        )
      },
      // Why outside the order: a delivery may wait on a permission answer (`onPermission: 'wait'`).
      (final) => this.host.sendAgentPrompt(handle, final, options)
    )
  }

  /** Runs `terminal.send` once on a logical renderer launch draft before bracketed-paste framing/chunking and Enter. */
  async evaluateLaunchDraft(
    ptyId: string,
    text: string,
    inputKind: TerminalInputKind,
    enter: boolean
  ): Promise<{ allowed: true; text: string; enter: boolean } | { allowed: false }> {
    if (inputKind === 'query-reply' || !text || !pluginHookWanted('terminal.send')) {
      return { allowed: true, text, enter }
    }
    const pty = this.host.getPty(ptyId)
    const handle = pty ? this.host.issueHandle(pty) : ptyId
    try {
      const action: TerminalSendAction = { text, enter }
      return await this.order.run(
        handle,
        'hooked',
        action,
        (value) =>
          runTerminalSendPluginHook(handle, value, inputKind, (rewritten) =>
            this.resumeScopes.assertRewrittenTextAllowed(rewritten, ptyId)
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
}
