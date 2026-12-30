import { AGENT_PROMPT_SUBMIT } from '#shared/agent-launch/startup/agent-prompt-injection'
import { claudeTranscriptConfigDir } from '#shared/agent-accounts/claude/claude-pane-account-folder'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { claudeSubmitInput } from '../../../claude/configuration/claude-submit-keybinding'
import { wslGatedReadFile } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isShellInFront } from './terminal-command-paint-record'
import type { TerminalInputDeps } from './terminal-input-contract'

// A stalled home folder must not hold a prompt that is already pasted.
const SUBMIT_INPUT_TIMEOUT_MS = 1000

/** The bytes that submit the prompt of the agent in this terminal, read from the user's own Claude keybindings. */
export async function readAgentSubmitInput(
  deps: Pick<TerminalInputDeps, 'host' | 'records' | 'agents'>,
  ptyId: string
): Promise<string> {
  const claude = readClaudeAtPrompt(deps, ptyId)
  if (!claude) {
    return AGENT_PROMPT_SUBMIT
  }
  const { paneKey, configDir } = claude
  const read = wslGatedReadFile(`${configDir}/keybindings.json`, 'utf8', 'exact')
  const input = read.then(async (keybindings) => {
    const bound = claudeSubmitInput(keybindings)
    if (
      bound === AGENT_PROMPT_SUBMIT ||
      (await deps.host.inputs.checkHookAgentPresence?.(paneKey, 0)) !== 'live'
    ) {
      return AGENT_PROMPT_SUBMIT
    }
    // Claude may have opened a dialog or left during the reads above.
    const current = readClaudeAtPrompt(deps, ptyId)
    return current?.paneKey === paneKey && current.configDir === configDir
      ? bound
      : AGENT_PROMPT_SUBMIT
  })
  return withTimeout(input, SUBMIT_INPUT_TIMEOUT_MS, AGENT_PROMPT_SUBMIT)
}

/** The Claude that takes typed prompts here. WSL is left out: its process can't be checked from Windows. */
function readClaudeAtPrompt(
  { records, agents }: Pick<TerminalInputDeps, 'records' | 'agents'>,
  ptyId: string
): { paneKey: string; configDir: string } | null {
  const pty = records.ptysById.get(ptyId)
  const agent = agents.getPtyAgent(ptyId)
  if (
    !pty ||
    pty.connectionId ||
    pty.isWsl ||
    isShellInFront(pty) ||
    (agent !== 'claude' && agent !== 'claude-agent-teams')
  ) {
    return null
  }
  const row = agents.readPtyAgentStatusRow(ptyId, pty)
  // A question or permission dialog takes Enter whatever submits the prompt.
  if (
    (row?.agentType !== 'claude' && row?.agentType !== 'claude-agent-teams') ||
    row.agentEnded ||
    row.state === 'blocked' ||
    row.state === 'waiting'
  ) {
    return null
  }
  const configDir = claudeTranscriptConfigDir(row.providerSession?.transcriptPath)
  return configDir ? { paneKey: row.paneKey, configDir } : null
}
