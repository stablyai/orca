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
const KEYBINDINGS_READ_TIMEOUT_MS = 1000

/** The bytes that submit the prompt of the agent in this terminal, read from the user's own Claude keybindings. */
export async function readAgentSubmitInput(
  { records, agents }: Pick<TerminalInputDeps, 'records' | 'agents'>,
  ptyId: string
): Promise<string> {
  const pty = records.ptysById.get(ptyId)
  if (!pty || pty.connectionId || isShellInFront(pty) || agents.getPtyAgent(ptyId) !== 'claude') {
    return AGENT_PROMPT_SUBMIT
  }
  const row = agents.readPtyAgentStatusRow(ptyId, pty)
  // A question or permission dialog takes Enter whatever submits the prompt.
  if (row?.agentType !== 'claude' || row.state === 'blocked' || row.state === 'waiting') {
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
  return withTimeout(read.then(claudeSubmitInput), KEYBINDINGS_READ_TIMEOUT_MS, AGENT_PROMPT_SUBMIT)
}
