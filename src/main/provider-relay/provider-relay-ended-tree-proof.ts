import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { verifyWindowsProcessTreeGone } from '../windows/windows-process-tree-identity'

/**
 * An ended relay whose daemon lists it as `treeCloseUnproven` and can never prove more: a daemon
 * from before it could (daemons outlive app updates), or one whose job never held the agent's
 * tree. Its chat would otherwise be refused a new agent until that daemon stops. Windows keeps a
 * dead parent's pid on its children, so whatever the exited agent started and left running still
 * shows in the process table: with the agent gone and nothing it started running, the flag is
 * dropped. A daemon that can still prove it (`treeCloseRetryable`) decides alone, as does every
 * daemon off Windows, where a dead agent's children can't be told from anyone else's.
 */
export async function settleEndedProviderRelayTree(
  info: ProviderRelayInfo,
  agent: { pid: number; processStartTimeMs: number | null },
  waitMs: number,
  platform: NodeJS.Platform = process.platform
): Promise<ProviderRelayInfo> {
  if (
    platform !== 'win32' ||
    info.exit === null ||
    info.treeCloseUnproven !== true ||
    info.treeCloseRetryable === true ||
    info.pid !== agent.pid ||
    agent.processStartTimeMs === null ||
    agent.processStartTimeMs <= 0
  ) {
    return info
  }
  const root = { pid: agent.pid, born: agent.processStartTimeMs }
  const verdict = await withTimeout(
    verifyWindowsProcessTreeGone({ root, members: [] }, true),
    waitMs,
    'unverifiable' as const
  )
  if (verdict !== 'exited') {
    return info
  }
  const { treeCloseUnproven: _unproven, ...settled } = info
  return settled
}
