import { AGENT_PROMPT_SUBMIT } from '#shared/agent-launch/startup/agent-prompt-injection'
import { TerminalSubmitInput } from '#shared/rpc-contract/terminal/terminal-submit-input-params'
import { defineMethod } from '../../core'

/** A window writes a chat prompt's keys itself, but only this host can read the agent's keybindings. */
export const TERMINAL_SUBMIT_INPUT_METHODS = [
  defineMethod({
    name: 'terminal.submitInput',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalSubmitInput,
    handler: async (params, { runtime, caller }): Promise<{ input: string }> => {
      const ptyId =
        'terminal' in params
          ? runtime.parts.records.resolveLiveLeafForHandle(params.terminal)?.ptyId
          : caller?.kind === 'desktop'
            ? params.ptyId
            : null
      return {
        input: ptyId
          ? await runtime.parts.input.readTerminalSubmitInput(ptyId)
          : AGENT_PROMPT_SUBMIT
      }
    }
  })
]
