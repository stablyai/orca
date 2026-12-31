import type { IncomingHttpHeaders } from 'node:http'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { AGENT_TOOL_DECISION_HEADER } from '../../tool-events/agent-tool-plugin-hooks'

/** Sent by hook scripts that print Orca's answer as context for a Claude Code prompt. */
export const CLAUDE_PROMPT_CONTEXT_DECISION = 'claude-user-prompt-submit-v1'
/** In a terminal's environment: its Claude hook waits for that answer instead of running async. */
export const PROMPT_CONTEXT_ENV = 'ORCA_AGENT_HOOK_PROMPT_CONTEXT'

export type TypingDeviceReader = {
  isOn: () => boolean
  /** The device the pane's last text was typed on; null when no person typed it. */
  deviceNameOf: (paneKey: string) => string | null
}

/** Tells Claude Code, with each prompt, which computer or phone the person is typing on. */
export class ClaudeTypingDeviceContext {
  private reader: TypingDeviceReader | null = null

  setReader(reader: TypingDeviceReader | null): void {
    this.reader = reader
  }

  isOn(): boolean {
    return this.reader?.isOn() === true
  }

  answer(headers: IncomingHttpHeaders, event: AgentHookEventPayload): string | null {
    if (
      event.hookEventName !== 'UserPromptSubmit' ||
      headers[AGENT_TOOL_DECISION_HEADER] !== CLAUDE_PROMPT_CONTEXT_DECISION ||
      !this.isOn()
    ) {
      return null
    }
    const device = this.reader?.deviceNameOf(event.paneKey)
    return device
      ? JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'UserPromptSubmit',
            // Quoted, because a paired device chooses its own name.
            additionalContext: `The user last typed in this terminal on the device named ${JSON.stringify(device)}.`
          }
        })
      : null
  }
}
