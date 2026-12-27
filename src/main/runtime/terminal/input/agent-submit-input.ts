import { AGENT_PROMPT_SUBMIT } from '#shared/agent-launch/startup/agent-prompt-injection'
import { claudeTranscriptConfigDir } from '#shared/agent-accounts/claude/claude-pane-account-folder'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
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
  const { records, agents } = deps
  const pty = records.ptysById.get(ptyId)
  if (!pty || pty.connectionId || isShellInFront(pty) || agents.getPtyAgent(ptyId) !== 'claude') {
    return AGENT_PROMPT_SUBMIT
  }
  const row = agents.readPtyAgentStatusRow(ptyId, pty)
  // A question or permission dialog takes Enter whatever submits the prompt.
  if (
    row?.agentType !== 'claude' ||
    row.agentEnded ||
    row.state === 'blocked' ||
    row.state === 'waiting'
  ) {
    return AGENT_PROMPT_SUBMIT
  }
  const configDir = claudeTranscriptConfigDir(row.providerSession?.transcriptPath)
  if (!configDir) {
    return AGENT_PROMPT_SUBMIT
  }
  const file = `${configDir}/keybindings.json`
  const inGuest = pty.isWsl && !isWindowsAbsolutePathLike(file)
  if (inGuest && !pty.wslDistro) {
    return AGENT_PROMPT_SUBMIT
  }
  const read = wslGatedReadFile(
    inGuest && pty.wslDistro ? toWindowsWslPath(file, pty.wslDistro) : file,
    'utf8',
    'exact'
  )
  const input = read.then(async (keybindings) => {
    const bound = claudeSubmitInput(keybindings)
    return bound === AGENT_PROMPT_SUBMIT || (await agentLeftPane(deps, row.paneKey))
      ? AGENT_PROMPT_SUBMIT
      : bound
  })
  return withTimeout(input, SUBMIT_INPUT_TIMEOUT_MS, AGENT_PROMPT_SUBMIT)
}

/** A killed or stopped agent can keep its row while the shell reads the keys. */
async function agentLeftPane(
  { host, agents }: Pick<TerminalInputDeps, 'host' | 'agents'>,
  paneKey: string
): Promise<boolean> {
  const presence = await host.inputs.checkHookAgentPresence?.(paneKey, 0)
  return presence === 'exited' || agents.readPaneAgentIdentity(paneKey)?.suspended === true
}
