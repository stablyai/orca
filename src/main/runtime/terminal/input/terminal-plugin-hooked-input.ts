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

  /** Live execution scope for targetless resume ownership checks on an existing terminal handle. */
  resolveTerminalResumeScopeForHandle(handle: string): Promise<ResumeCommandScope | undefined> {
    const ptyId = this.resolvePtyIdForResumeCheck(handle)
    return ptyId ? this.resolveTerminalResumeScopeByPtyId(ptyId) : Promise.resolve(undefined)
  }

  /** Live execution scope for targetless resume ownership checks on an existing PTY. */
  async resolveTerminalResumeScopeByPtyId(
    ptyId: string,
    cwdOverride?: string | null
  ): Promise<ResumeCommandScope | undefined> {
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
    // Always probe the PTY's live cwd so a caller-supplied cwd can only tighten, never weaken, the check.
    const liveCwd = await this.probeTerminalLiveCwd(ptyId)
    if (!liveCwd) {
      return distroScope
    }
    const explicitCwd = cwdOverride?.trim()
    return {
      cwd: liveCwd,
      ...(explicitCwd && explicitCwd !== liveCwd ? { additionalCwds: [explicitCwd] } : {}),
      ...distroScope
    }
  }

  private resolvePtyIdForResumeCheck(handle: string): string | null {
    return this.getLivePtyForHandle(handle)?.pty.ptyId ?? this.handles.get(handle)?.ptyId ?? null
  }

  private async probeTerminalLiveCwd(ptyId: string): Promise<string | null> {
    if (!this.ptyController?.getCwd) {
      return null
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const cwd = await Promise.race([
        this.ptyController.getCwd(ptyId).catch(() => null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 1000)
          timer.unref?.()
        })
      ])
      return cwd && cwd.trim().length > 0 ? cwd : null
    } finally {
      clearTimeout(timer)
    }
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
}
