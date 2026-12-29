import { TerminalNotWritableError } from '../terminal-write-error'
import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import {
  agentPromptTakesLeadLine,
  buildAgentPromptPasteBytes
} from '#shared/agent-launch/startup/agent-prompt-injection'
import { wrapTerminalBracketedPasteText } from '#shared/terminal/input/terminal-bracketed-paste-text'
import type { AgentPromptControls } from './agent-prompt-controls'
import { agentPromptObservationSignal } from './agent-prompt-signals'
import { AgentPromptSubmissions } from './agent-prompt-submissions'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import { AgentPromptWriter } from './agent-prompt-writer'
import { isShellInFront } from './terminal-command-paint-record'
import type { TerminalInputDeps } from './terminal-input-contract'
import { assertTerminalInputWithinLimitWithYield } from './terminal-send-payload'
import { readHandlePtyId, resolveTerminalSendTarget } from './terminal-send-target'

/** Sends whole prompts to agents, one at a time per terminal, once plugin hooks let them through. */
export class AgentPromptSends {
  private readonly writer: AgentPromptWriter
  private readonly submissions: AgentPromptSubmissions

  constructor(
    private readonly deps: TerminalInputDeps,
    private readonly controls: AgentPromptControls
  ) {
    const { records, ptyHost, agents } = deps
    this.writer = new AgentPromptWriter(deps, controls)
    this.submissions = new AgentPromptSubmissions(
      {
        getLifecycleGeneration: (ptyId) => records.ptyGenerations.of(ptyId),
        assertHandleTargetsPty: (handle, ptyId) =>
          records.assertLiveTerminalHandleTargetsPty(handle, ptyId),
        getActivity: (handle, ptyId) => controls.readActivity(handle, ptyId),
        getPaneKey: (handle) => records.getPaneKeyForTerminalHandle(handle),
        subscribeTransitions: (listener) => agents.agentTransitions.subscribe(listener),
        subscribeToExit: (ptyId, exited) => ptyHost.subscribeToPtyExit(ptyId, exited),
        write: (...args) => this.writer.write(...args)
      },
      controls.writability,
      agents.restoredAgentDialogs
    )
  }

  async send(
    handle: string,
    prompt: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const { records, ptyHost, queries } = this.deps
    // A slept agent wakes first, and a saved pane main holds with no terminal starts first (once, shared).
    const signal = agentPromptObservationSignal(options)
    const starting = queries().restoredHandlePanes.start(handle, { signal })
    if (starting) {
      const target = await starting
      return { ...(await this.send(target, prompt, options)), handle }
    }
    await ptyHost.endpointReattachWait.wait(readHandlePtyId(records, handle), { signal })
    const { ptyId, paneOnly } = resolveTerminalSendTarget(records, handle)
    const payload = this.buildPayload(ptyId, prompt, options)
    await assertTerminalInputWithinLimitWithYield(payload)
    // Writes to an unknown id vanish silently. Refuse only a proven absence: a restored daemon may not know yet.
    if (paneOnly && (await records.leafPtyAbsence.isProvenAbsent(ptyId))) {
      throw new TerminalNotWritableError('terminal_not_writable')
    }
    if (needsSubmission(options)) {
      return await this.submissions.submit(handle, ptyId, prompt, payload, options)
    }
    const generation = records.ptyGenerations.of(ptyId)
    const delivery = await this.submissions.serialize(ptyId, generation, signal, async () => {
      records.assertLiveTerminalHandleTargetsPty(handle, ptyId)
      this.controls.writability.assertGeneration(ptyId, generation)
      return await this.writer.write(handle, ptyId, generation, payload, {
        ...options,
        promptForSchedule: prompt
      })
    })
    return {
      handle,
      accepted: true,
      bytesWritten: delivery.bytesWritten,
      ...(delivery.prompt ? { prompt: delivery.prompt } : {})
    }
  }

  private buildPayload(
    ptyId: string,
    prompt: string,
    options: RuntimeAgentPromptWriteOptions
  ): string {
    // A launch prompt replaced the desktop's draft paste, so it sends that paste's bytes.
    if (options.inputKind === 'launch') {
      return wrapTerminalBracketedPasteText(prompt)
    }
    // The program in front reads the bytes; what was launched stands in for it only during startup.
    const pty = this.deps.records.ptysById.get(ptyId)
    const agent =
      pty?.foregroundAgent ??
      pty?.launchAgent ??
      (pty && !isShellInFront(pty) ? pty.launchCommandAgent : null)
    return buildAgentPromptPasteBytes(
      prompt,
      agentPromptTakesLeadLine(agent) ? options.leadLine : undefined
    )
  }
}

/** The caller waits out a permission question, or names the process it means. */
function needsSubmission(options: RuntimeAgentPromptWriteOptions): boolean {
  return options.onPermission === 'wait' || options.expectedBinding !== undefined
}
