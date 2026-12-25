import { agentPromptObservationSignal } from './agent-prompt-signals'
import type { RuntimeTerminalWriteOptions } from './runtime-terminal-writer'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalSend
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import { TerminalPaneRecovery } from '../recovery/terminal-pane-recovery'
import { OrcaRuntimeWithResolveTerminalPane } from '../recovery/resolve-terminal-pane'
import { wrapTerminalBracketedPasteText } from '../../../../shared/terminal/input/terminal-bracketed-paste-text'
import { LeafPtyAbsence } from './leaf-pty-absence'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import type { TerminalHandleRecord } from '../identity/terminal-handle-records'
import {
  assertTerminalInputWithinLimitWithYield,
  buildTerminalSendPayload
} from './terminal-send-payload'
import {
  agentPromptTakesLeadLine,
  buildAgentPromptPasteBytes
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { isShellInFront } from './terminal-command-paint-record'
import type { AgentPromptWritability } from './agent-prompt-writability'
import type { AgentPromptSubmissions } from './agent-prompt-submissions'
import { TerminalResumeScopes } from './terminal-resume-scopes'
import { PluginHookedTerminalInput } from './terminal-plugin-hooked-input'
import type { ResumeCommandScope } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { createTerminalWriteGuards } from './terminal-input-admission'

export abstract class OrcaRuntimeWithControllerKnowsPtyIsLive extends OrcaRuntimeWithResolveTerminalPane {
  protected abstract getLiveLeafForHandle(handle: string): {
    record: TerminalHandleRecord
    leaf: RuntimeLeafRecord
  }
  protected abstract writeTerminalAgentPrompt(
    handle: string,
    ptyId: string,
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<{ submits: number; bytesWritten: number; prompt?: RuntimeTerminalPromptDelivery }>

  protected abstract readonly agentPromptWritability: AgentPromptWritability
  protected abstract readonly agentPromptSubmissions: AgentPromptSubmissions

  protected readonly leafPtyAbsence = new LeafPtyAbsence(() => this.ptyController)

  readonly terminalPaneRecovery = new TerminalPaneRecovery({
    getPaneKeyForHandle: (handle) => this.getPaneKeyForTerminalHandle(handle),
    getHandleRecord: (handle) => this.handles.get(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getWorktreeIdForHandle: (handle) => this.getTerminalWorktreeIdForHandle(handle),
    getPtyForPane: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
    resolvePane: (paneKey, worktreeId) => this.resolveTerminalPane(paneKey, worktreeId),
    getRecentExpiredSshLease: (worktreeId, tabId, leafId, ptyId) =>
      this.expiredSshPaneLeases.find(worktreeId, tabId, leafId, ptyId),
    getPtyLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
    createTerminal: (selector, options) => this.createTerminal(selector, options)
  })

  /** The PTY a handle names right now, read without resolving or refusing the handle. */
  private handlePtyId(handle: string): string | undefined {
    return (
      this.getLivePtyForHandle(handle)?.pty.ptyId ?? this.handles.get(handle)?.ptyId ?? undefined
    )
  }

  /** sendTerminal once plugin hooks decided. */
  protected async sendTerminalAfterPluginHooks(
    handle: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    options: RuntimeTerminalWriteOptions
  ): Promise<RuntimeTerminalSend> {
    // An idle agent ignores a bare interrupt; a slept one is not woken for it, nor for a terminal's
    // query reply, which answers the stopped process and is refused as on a disconnected pane.
    const queryReply = options.inputKind === 'query-reply'
    if ((queryReply || (!action.text && !action.enter)) && this.sleptAgents.find(handle)) {
      return { handle, accepted: !queryReply, bytesWritten: 0 }
    }
    // A slept agent wakes first; with the switch, a saved pane main holds with no terminal starts first (once, shared).
    const starting = this.restoredHandlePanes.start(handle, { signal: options.signal })
    if (starting) {
      const target = await starting
      return { ...(await this.sendTerminalAfterPluginHooks(target, action, options)), handle }
    }
    // Before resolving the target: a terminal closed or replaced during the wait is then refused, not written.
    await this.waitForPtyEndpointReattach(this.handlePtyId(handle), options)
    const pty = this.getLivePtyForHandle(handle)
    if (pty) {
      if (!pty.pty.connected) {
        throw new Error('terminal_not_writable')
      }
      const payload = buildTerminalSendPayload(action)
      if (payload === null) {
        throw new Error('invalid_terminal_send')
      }
      await assertTerminalInputWithinLimitWithYield(action.text)
      if (!(await this.launchComposerAdmitsSubmit(pty.pty.ptyId, action, options))) {
        return { handle, accepted: false, bytesWritten: 0 }
      }
      return await this.writeTerminalActionCounted(handle, pty.pty.ptyId, action, payload, options)
    }

    const { leaf } = this.getLiveLeafForHandle(handle)
    if (!leaf.writable || !leaf.ptyId) {
      throw new Error('terminal_not_writable')
    }
    const payload = buildTerminalSendPayload(action)
    if (payload === null) {
      throw new Error('invalid_terminal_send')
    }
    await assertTerminalInputWithinLimitWithYield(action.text)
    // Graph writability can be stale and unknown-id writes no-op; refuse only controller-proven absence, permitting unknown restored-daemon liveness.
    if (await this.leafPtyAbsence.isProvenAbsent(leaf.ptyId)) {
      throw new Error('terminal_not_writable')
    }
    if (!(await this.launchComposerAdmitsSubmit(leaf.ptyId, action, options))) {
      return { handle, accepted: false, bytesWritten: 0 }
    }

    return await this.writeTerminalActionCounted(handle, leaf.ptyId, action, payload, options)
  }

  /** A send that stopped partway reports the bytes the provider already took, not zero. */
  private async writeTerminalActionCounted(
    handle: string,
    ptyId: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    payload: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<RuntimeTerminalSend> {
    let written = 0
    const writeSettlement = await this.writeTerminalAction(ptyId, action, payload, {
      ...options,
      afterWrite: async (id, data) => {
        written += Buffer.byteLength(data, 'utf8')
        await options.afterWrite?.(id, data)
      }
    })
    const accepted = !writeSettlement || writeSettlement.outcome === 'accepted'
    return {
      handle,
      accepted,
      ...(writeSettlement ? { writeSettlement } : {}),
      bytesWritten: accepted ? Buffer.byteLength(payload, 'utf8') : written
    }
  }

  private async launchComposerAdmitsSubmit(
    ptyId: string,
    action: { enter?: boolean },
    options: RuntimeTerminalWriteOptions
  ): Promise<boolean> {
    if (!(options.waitForLaunchComposer && action.enter)) {
      return true
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    return (
      // No pending watch: not a fresh launch, or its watch already settled.
      ((await this.launchComposerReadyByPtyId.get(ptyId)) ?? true) &&
      // A held send must not land in a replacement process or outlive its cancelled request.
      this.getPtyLifecycleGeneration(ptyId) === generation &&
      options.signal?.aborted !== true
    )
  }

  /** sendTerminalAgentPrompt once plugin hooks decided. */
  protected async sendAgentPromptAfterPluginHooks(
    handle: string,
    prompt: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<RuntimeTerminalSend> {
    // Why the consuming agent: the foreground process reads the bytes; launchAgent covers startup.
    const payloadFor = (ptyId: string): string => {
      // Why: a launch prompt replaced the desktop's draft paste, so it sends that paste's bytes.
      if (options.inputKind === 'launch') {
        return wrapTerminalBracketedPasteText(prompt)
      }
      const pty = this.ptysById.get(ptyId)
      const agent =
        pty?.foregroundAgent ??
        pty?.launchAgent ??
        (pty && !isShellInFront(pty) ? pty.launchCommandAgent : null)
      return buildAgentPromptPasteBytes(
        prompt,
        agentPromptTakesLeadLine(agent) ? options.leadLine : undefined
      )
    }
    // A slept agent wakes first; with the switch, a saved pane main holds with no terminal starts first (once, shared).
    const signal = agentPromptObservationSignal(options)
    const starting = this.restoredHandlePanes.start(handle, { signal })
    if (starting) {
      const target = await starting
      return { ...(await this.sendAgentPromptAfterPluginHooks(target, prompt, options)), handle }
    }
    await this.waitForPtyEndpointReattach(this.handlePtyId(handle), { signal })
    const pty = this.getLivePtyForHandle(handle)
    let ptyId: string
    if (pty) {
      if (!pty.pty.connected) {
        throw new Error('terminal_not_writable')
      }
      ptyId = pty.pty.ptyId
    } else {
      const { leaf } = this.getLiveLeafForHandle(handle)
      if (!leaf.writable || !leaf.ptyId) {
        throw new Error('terminal_not_writable')
      }
      ptyId = leaf.ptyId
    }
    const payload = payloadFor(ptyId)
    await assertTerminalInputWithinLimitWithYield(payload)
    // Use the same absence gate as sendTerminal; unknown liveness still permits the prompt.
    if (!pty && (await this.leafPtyAbsence.isProvenAbsent(ptyId))) {
      throw new Error('terminal_not_writable')
    }
    if (agentPromptWriteOptsIn(options)) {
      return await this.agentPromptSubmissions.submit(handle, ptyId, prompt, payload, options)
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const delivery = await this.agentPromptSubmissions.serialize(
      ptyId,
      generation,
      signal,
      async () => {
        this.assertLiveTerminalHandleTargetsPty(handle, ptyId)
        this.agentPromptWritability.assertGeneration(ptyId, generation)
        return await this.writeTerminalAgentPrompt(handle, ptyId, generation, payload, {
          ...options,
          promptForSchedule: prompt
        })
      }
    )
    return {
      handle,
      accepted: true,
      bytesWritten: delivery.bytesWritten,
      ...(delivery.prompt ? { prompt: delivery.prompt } : {})
    }
  }

  protected readonly terminalResumeScopes = new TerminalResumeScopes({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getWslDistro: (ptyId) => this.wslDistroByPtyId.get(ptyId),
    getPtyId: (handle) => this.handlePtyId(handle),
    ensureStructuredSessionHost: () => this.ensureStructuredAgentSessionHost()
  })

  private readonly pluginHookedInput = new PluginHookedTerminalInput(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getLivePty: (handle) => this.getLivePtyForHandle(handle)?.pty,
      getPtyId: (handle) => this.handlePtyId(handle),
      issueHandle: (pty) => this.issuePtyHandle(pty),
      send: (handle, action, options) => this.sendTerminalAfterPluginHooks(handle, action, options),
      sendAgentPrompt: (handle, prompt, options) =>
        this.sendAgentPromptAfterPluginHooks(handle, prompt, options)
    },
    this.terminalResumeScopes
  )

  sendTerminal(
    ...args: Parameters<PluginHookedTerminalInput['send']>
  ): Promise<RuntimeTerminalSend> {
    return this.pluginHookedInput.send(...args)
  }

  sendTerminalAgentPrompt(
    ...args: Parameters<PluginHookedTerminalInput['sendAgentPrompt']>
  ): Promise<RuntimeTerminalSend> {
    return this.pluginHookedInput.sendAgentPrompt(...args)
  }

  evaluateLaunchDraftPluginHook(
    ...args: Parameters<PluginHookedTerminalInput['evaluateLaunchDraft']>
  ): ReturnType<PluginHookedTerminalInput['evaluateLaunchDraft']> {
    return this.pluginHookedInput.evaluateLaunchDraft(...args)
  }

  resolveTerminalResumeScopeForHandle(handle: string): ResumeCommandScope | undefined {
    return this.terminalResumeScopes.forHandle(handle)
  }

  resolveTerminalResumeScopeByPtyId(
    ptyId: string,
    trustedCwd?: string | null
  ): ResumeCommandScope | undefined {
    return this.terminalResumeScopes.byPtyId(ptyId, trustedCwd)
  }

  private writeTerminalAction(
    ptyId: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    payload: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    return this.terminalWriter.writeAction(
      ptyId,
      action,
      payload,
      this.withInputGuards(options, payload)
    )
  }

  protected writeTerminalInputChunks(
    ptyId: string,
    text: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    return this.terminalWriter.writeChunks(ptyId, text, this.withInputGuards(options, text))
  }

  private withInputGuards(options: RuntimeTerminalWriteOptions, payload: string) {
    return createTerminalWriteGuards(
      this,
      options,
      (id) => this.ptyController?.prepareInput?.(id),
      (id) => this.getPtyLifecycleGeneration(id),
      payload
    )
  }
}

function agentPromptWriteOptsIn(options: RuntimeAgentPromptWriteOptions): boolean {
  return options.onPermission === 'wait' || options.expectedBinding !== undefined
}
