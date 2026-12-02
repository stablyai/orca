import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  readCodexHookHomeStatus,
  readRealHomeCodexHookStatus,
  type CodexHookStatusTarget
} from '../../hooks/reconciliation/codex-hook-status'
import { readEveryMemoizedCodexHookHashes } from '../hooks/codex-hook-trust-memo'

/** The trust worker's half of a Codex status read: the config parsing main prepared it for. */
export async function readCodexHookStatusAt(
  target: CodexHookStatusTarget
): Promise<AgentHookInstallStatus> {
  const knownHashes = [...target.answeredHashes, ...(await readEveryMemoizedCodexHookHashes())]
  return target.home.kind === 'real'
    ? readRealHomeCodexHookStatus(target.answer, knownHashes)
    : readCodexHookHomeStatus(target.home.path, target.answer, knownHashes)
}
