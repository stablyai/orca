import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import { AGENT_PROMPT_SUBMIT } from '#shared/agent-launch/startup/agent-prompt-injection'
import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import { writeRefused } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import { LazyRuntimeTerminalWriter } from '../../construction/lazy-runtime-terminal-io'
import { readAgentSubmitInput } from './agent-submit-input'
import { resolvePtyWriteHostPlatform } from './pty-write-host-platform'
import type { RuntimeTerminalWriteOptions } from './runtime-terminal-writer'
import { createTerminalWriteGuards } from './terminal-input-admission'
import type { TerminalInputDeps } from './terminal-input-contract'
import {
  assertTerminalInputWithinLimitWithYield,
  buildTerminalSendPayload
} from './terminal-send-payload'
import { readHandlePtyId, resolveTerminalSendTarget } from './terminal-send-target'

type TerminalSendAction = { text?: string; enter?: boolean; interrupt?: boolean }

/** Writes text and keys into a terminal, once plugin hooks let them through. */
export class TerminalTextSends {
  private readonly terminalWriter: LazyRuntimeTerminalWriter
  private previewWriter?: LazyRuntimeTerminalWriter

  constructor(private readonly deps: TerminalInputDeps) {
    this.terminalWriter = this.createWriter()
  }

  private createWriter(policy?: 'typing'): LazyRuntimeTerminalWriter {
    const { records, ptyHost, agents } = this.deps
    return new LazyRuntimeTerminalWriter([
      (ptyId, data, inputKind) => ptyHost.ptyController?.write(ptyId, data, inputKind) ?? false,
      (ptyId) => resolvePtyWriteHostPlatform(records.ptysById.get(ptyId)),
      (ptyId) => agents.getPtyAgent(ptyId),
      (ptyId, data, inputKind) =>
        ptyHost.ptyController?.writeWithSettlement?.(ptyId, data, inputKind, policy) ??
        writeRefused('provider_cannot_settle'),
      (ptyId) => agents.claimIdleShellPromptForPty(ptyId),
      (ptyId) => readAgentSubmitInput(this.deps, ptyId)
    ])
  }

  async send(
    handle: string,
    action: TerminalSendAction,
    options: RuntimeTerminalWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const { records, ptyHost, queries, resume } = this.deps
    // An idle agent ignores a bare interrupt; a slept one is not woken for it, nor for a terminal's
    // query reply, which answers the stopped process and is refused as on a disconnected pane.
    const queryReply = options.inputKind === 'query-reply'
    if ((queryReply || (!action.text && !action.enter)) && resume().sleptAgents.find(handle)) {
      return { handle, accepted: !queryReply, bytesWritten: 0 }
    }
    // A slept agent wakes first, and a saved pane main holds with no terminal starts first (once, shared).
    const starting = queries().restoredHandlePanes.start(handle, { signal: options.signal })
    if (starting) {
      const target = await starting
      return { ...(await this.send(target, action, options)), handle }
    }
    // Before resolving the target: a terminal closed or replaced during the wait is then refused, not written.
    await ptyHost.endpointReattachWait.wait(readHandlePtyId(records, handle), options)
    const { ptyId, paneOnly } = resolveTerminalSendTarget(records, handle)
    const payload = buildTerminalSendPayload(action)
    if (payload === null) {
      throw new Error('invalid_terminal_send')
    }
    await assertTerminalInputWithinLimitWithYield(action.text)
    // Writes to an unknown id vanish silently. Refuse only a proven absence: a restored daemon may not know yet.
    if (paneOnly && (await records.leafPtyAbsence.isProvenAbsent(ptyId))) {
      throw new Error('terminal_not_writable')
    }
    if (!(await this.launchComposerAdmitsSubmit(ptyId, action, options))) {
      return { handle, accepted: false, bytesWritten: 0 }
    }
    let bytesWritten = Buffer.byteLength(payload, 'utf8')
    // A send that stopped partway reports the bytes the provider already took, not zero.
    let written = 0
    const writeSettlement = await this.terminalWriter.writeAction(
      ptyId,
      action,
      payload,
      this.withInputGuards(
        {
          ...options,
          ...(options.finishOnceTyping ? { signal: undefined } : {}),
          onEnterInput: (input) => {
            bytesWritten += Buffer.byteLength(input, 'utf8') - AGENT_PROMPT_SUBMIT.length
          },
          afterWrite: async (id, data) => {
            written += Buffer.byteLength(data, 'utf8')
            await options.afterWrite?.(id, data)
          }
        },
        payload
      )
    )
    const accepted = !writeSettlement || writeSettlement.outcome === 'accepted'
    return {
      handle,
      accepted,
      ...(writeSettlement ? { writeSettlement } : {}),
      bytesWritten: accepted ? bytesWritten : written
    }
  }

  /** Raw keystrokes from the pop-out dashboard's preview; a phone holding the terminal still locks them out. */
  async writePreview(ptyId: string, data: string): Promise<boolean> {
    if (data.length === 0) {
      return false
    }
    try {
      await assertTerminalInputWithinLimitWithYield(data)
      const options: RuntimeTerminalWriteOptions = {
        inputKind: 'driving',
        inputSource: 'desktop',
        requireWriteSettlement: isDesktopCoreOwnerBackend() ? true : undefined
      }
      const writer = options.requireWriteSettlement
        ? (this.previewWriter ??= this.createWriter('typing'))
        : this.terminalWriter
      const result = await writer.writeChunks(ptyId, data, this.withInputGuards(options, data))
      return !options.requireWriteSettlement || result?.outcome === 'accepted'
    } catch {
      return false
    }
  }

  private async launchComposerAdmitsSubmit(
    ptyId: string,
    action: TerminalSendAction,
    options: RuntimeTerminalWriteOptions
  ): Promise<boolean> {
    if (!(options.waitForLaunchComposer && action.enter)) {
      return true
    }
    const { ptyGenerations } = this.deps.records
    const generation = ptyGenerations.of(ptyId)
    return (
      // No pending watch: not a fresh launch, or its watch already settled.
      ((await this.deps.startupPrompts().launchComposerReady(ptyId)) ?? true) &&
      // A held send must not land in a replacement process or outlive its cancelled request.
      ptyGenerations.of(ptyId) === generation &&
      options.signal?.aborted !== true
    )
  }

  private withInputGuards(
    options: RuntimeTerminalWriteOptions,
    payload: string
  ): RuntimeTerminalWriteOptions {
    const { records, ptyHost, views } = this.deps
    const { inputSource = 'programmatic', afterWrite } = options
    return createTerminalWriteGuards(
      views,
      inputSource === 'programmatic'
        ? {
            ...options,
            afterWrite: (ptyId, data) => {
              records.terminalRunFacts.noteProgramInput(ptyId)
              return afterWrite?.(ptyId, data)
            }
          }
        : options,
      (ptyId) => ptyHost.ptyController?.prepareInput?.(ptyId),
      (ptyId) => records.ptyGenerations.of(ptyId),
      payload
    )
  }
}
