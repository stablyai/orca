import { AGENT_PROMPT_SUBMIT } from '#shared/agent-launch/startup/agent-prompt-injection'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { getRemoteRuntimePtyOwner } from '../identity/remote-runtime-pty-owner'
import type { RemotePtyOwner } from '../streams/runtime-terminal-data-subscription'

const SUBMIT_INPUT_TIMEOUT_MS = 2000

/** The bytes that submit the prompt of the agent in this terminal; Enter when its host can't say. */
export async function readRuntimePtySubmitInput(
  ptyId: string,
  pinnedOwner?: RemotePtyOwner
): Promise<string> {
  const owner = pinnedOwner ?? getRemoteRuntimePtyOwner(ptyId)
  try {
    const { input } = await callRuntimeRpc(
      owner?.target ?? { kind: 'local' },
      'terminal.submitInput',
      owner ? { terminal: owner.terminal } : { ptyId },
      { timeoutMs: SUBMIT_INPUT_TIMEOUT_MS }
    )
    return input
  } catch {
    return AGENT_PROMPT_SUBMIT
  }
}
