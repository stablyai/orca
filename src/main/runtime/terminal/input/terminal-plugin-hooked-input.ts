import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  assertLegacyAiVaultResumeCommandAllowed,
  type ResumeCommandScope
} from '../../../ai-vault/structured-sessions/structured-session-ownership'
import {
  PluginHookDeniedError,
  pluginHookWanted
} from '../../../plugins/hooks/plugin-hook-dispatch'
import type { RuntimeTerminalWriteOptions } from './runtime-terminal-writer'
import { OrcaRuntimeWithControllerKnowsPtyIsLive } from './terminal-input-dispatch'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import {
  AgentPromptReceipts,
  type AgentPromptBinding,
  type AgentPromptReceiptsHost
} from './agent-prompt-receipts'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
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

  protected readonly agentPromptCorrelation = new AgentPromptRequestCorrelation()

  protected readonly agentPromptReceipts = new AgentPromptReceipts({
    correlation: this.agentPromptCorrelation,
    getBinding: (handle) => this.getTerminalPromptRequestBinding(handle),
    getActivity: (handle, ptyId, waitTextCache) =>
      this.getAgentPromptActivity(handle, ptyId, waitTextCache),
    getExplicitStatus: (handle, ptyId) => this.getFreshExplicitAgentStatusForHandle(handle, ptyId),
    getPty: (ptyId) => this.ptysById.get(ptyId)
  })

  protected abstract getAgentPromptActivity(
    ...args: Parameters<AgentPromptReceiptsHost['getActivity']>
  ): ReturnType<AgentPromptReceiptsHost['getActivity']>

  protected abstract getFreshExplicitAgentStatusForHandle(
    ...args: Parameters<AgentPromptReceiptsHost['getExplicitStatus']>
  ): ReturnType<AgentPromptReceiptsHost['getExplicitStatus']>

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
              this.assertRewrittenTerminalTextAllowed(text, this.resolvePtyIdForResumeCheck(handle))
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
        return runAgentPromptPluginHook(
          {
            handle,
            prompt: value,
            inputKind: options.inputKind,
            agent: pty?.foregroundAgent ?? pty?.launchAgent ?? null
          },
          (text) =>
            this.assertRewrittenTerminalTextAllowed(text, this.resolvePtyIdForResumeCheck(handle))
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
            this.assertRewrittenTerminalTextAllowed(rewritten, ptyId)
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

  /** Execution scope for resume ownership checks on an existing terminal handle (sync, no OSC7 probe). */
  resolveTerminalResumeScopeForHandle(handle: string): ResumeCommandScope | undefined {
    const ptyId = this.resolvePtyIdForResumeCheck(handle)
    return ptyId ? this.resolveTerminalResumeScopeByPtyId(ptyId) : undefined
  }

  /** Execution host/distro scope for resume checks; cwd is accepted only when bound to the caller's own spawn. */
  resolveTerminalResumeScopeByPtyId(
    ptyId: string,
    trustedCwd?: string | null
  ): ResumeCommandScope | undefined {
    if (getPtyExecutionHost(ptyId)) {
      return { remote: true }
    }
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return undefined
    }
    if (pty.connectionId) {
      return { remote: true }
    }
    const wslDistro = this.wslDistroByPtyId.get(ptyId) ?? pty.wslDistro ?? null
    if (wslDistro) {
      return { wslDistro }
    }
    const distroScope =
      process.platform !== 'win32' || pty.isWsl === false ? { wslDistro: null } : {}
    const cwd = trustedCwd?.trim()
    return cwd ? { cwd, ...distroScope } : distroScope
  }

  private resolvePtyIdForResumeCheck(handle: string): string | null {
    return this.getLivePtyForHandle(handle)?.pty.ptyId ?? this.handles.get(handle)?.ptyId ?? null
  }

  /** The checks callers ran on the original text, run again on what a plugin wrote. */
  protected async assertRewrittenTerminalTextAllowed(
    text: string,
    ptyId?: string | null
  ): Promise<void> {
    await assertLegacyAiVaultResumeCommandAllowed(
      text,
      () => this.ensureStructuredAgentSessionHost(),
      ptyId ? () => this.resolveTerminalResumeScopeByPtyId(ptyId) : undefined
    )
  }

  getTerminalPromptRequestBinding(handle: string): AgentPromptBinding {
    const live = this.getLivePtyForHandle(handle)
    const ptyId = live?.pty.ptyId ?? this.getLiveLeafForHandle(handle).leaf.ptyId
    if (!ptyId) {
      throw new Error('terminal_not_writable')
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const incarnationId = live?.pty.incarnationId ?? this.ptysById.get(ptyId)?.incarnationId
    return {
      ptyId,
      processIncarnation: incarnationId ?? `${this.runtimeId}:${ptyId}:${generation}`,
      generation
    }
  }

  registerCarriedLaunchPromptDelivery(
    ...args: Parameters<AgentPromptReceipts['registerCarriedLaunch']>
  ): ReturnType<AgentPromptReceipts['registerCarriedLaunch']> {
    return this.agentPromptReceipts.registerCarriedLaunch(...args)
  }

  forgetTerminalAgentPromptRequest(...args: Parameters<AgentPromptReceipts['forget']>): void {
    this.agentPromptReceipts.forget(...args)
  }

  observeTerminalAgentPrompt(
    ...args: Parameters<AgentPromptReceipts['observe']>
  ): ReturnType<AgentPromptReceipts['observe']> {
    return this.agentPromptReceipts.observe(...args)
  }

  readTerminalAgentPromptAftermath(
    ...args: Parameters<AgentPromptReceipts['readAftermath']>
  ): ReturnType<AgentPromptReceipts['readAftermath']> {
    return this.agentPromptReceipts.readAftermath(...args)
  }

  protected clearAgentPromptCorrelationForPty(ptyId: string): void {
    this.agentPromptCorrelation.clearForPty(ptyId)
  }
}
