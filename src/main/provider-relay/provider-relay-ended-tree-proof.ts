import { readlink } from 'node:fs/promises'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import {
  DEADLINE_PASSED,
  createSettleNotifier,
  monotonicNow
} from '../../shared/concurrency/deadline-settle-notifier'
import { loadLibprocAddon } from '../../shared/process-observation/darwin/libproc-addon'
import {
  isNativeReaderHealthy,
  readFreshNativeTable,
  registerNativeRequest
} from '../../shared/process-observation/darwin/libproc-native-reads'
import { ORCAD_WSL_HOST_ENV } from '../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { inspectProcessSignal } from '../daemon/endpoint/identity/daemon-process-inspection'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { verifyWindowsProcessTreeGone } from '../windows/windows-process-tree-identity'
import { isWslGuestProcessAsync } from '../wsl/filesystem/wsl-guest-windows-drive-path'

type ListingClient = Pick<
  DaemonClient,
  'getDaemonIdentity' | 'getAuthenticatedConnectionGeneration'
>
type ListingSource = { client: ListingClient; instance: string }

// The lookup is shared across callers, which each have their own wait budget.
const NAMESPACE_PROBE_TIMEOUT_MS = 3_000
const namespaceProofs = new WeakMap<
  ListingClient,
  { generation: number; wait: ReturnType<typeof createSettleNotifier<boolean>> }
>()

/** A daemon that can still prove its tree (`treeCloseRetryable`) decides alone. */
export async function settleEndedProviderRelayTree(
  info: ProviderRelayInfo,
  agent: { pid: number; processStartTimeMs: number | null; hostId?: string },
  waitMs: number,
  source?: ListingSource
): Promise<ProviderRelayInfo> {
  if (
    info.exit === null ||
    info.treeCloseUnproven !== true ||
    info.treeCloseRetryable === true ||
    info.pid !== agent.pid ||
    agent.processStartTimeMs === null ||
    agent.processStartTimeMs <= 0
  ) {
    return info
  }
  if (process.platform === 'win32') {
    // Windows retains the dead parent's PID on its children.
    const root = { pid: agent.pid, born: agent.processStartTimeMs }
    const verdict = await withTimeout(
      verifyWindowsProcessTreeGone({ root, members: [] }, true),
      waitMs,
      'unverifiable' as const
    )
    if (verdict !== 'exited') {
      return info
    }
  } else {
    const { code, signal } = info.exit
    // A killed supervisor or one that failed to reap may have left its detached provider alive.
    if (
      !source ||
      agent.hostId !== LOCAL_EXECUTION_HOST_ID ||
      !Number.isSafeInteger(agent.pid) ||
      agent.pid < 2 ||
      code === 1 ||
      (signal !== null && signal !== 'SIGTERM' && signal !== 'SIGINT' && signal !== 'SIGHUP') ||
      !(await samePidNamespace(source, waitMs)) ||
      inspectProcessSignal(-agent.pid) !== 'missing'
    ) {
      return info
    }
  }
  const { treeCloseUnproven: _unproven, ...settled } = info
  return settled
}

async function samePidNamespace({ client, instance }: ListingSource, waitMs: number) {
  const platform = process.platform
  if (platform !== 'linux' && platform !== 'darwin') {
    return false
  }
  const daemon = client.getDaemonIdentity()
  const generation = client.getAuthenticatedConnectionGeneration()
  if (daemon?.launchNonce !== instance || generation === null) {
    return false
  }
  let proof = namespaceProofs.get(client)
  if (proof?.generation !== generation) {
    const verified = verifyPidNamespace(daemon, platform, waitMs)
    const wait = createSettleNotifier(verified)
    proof = { generation, wait }
    namespaceProofs.set(client, proof)
    void verified.then((matches) => {
      if (!matches && namespaceProofs.get(client)?.wait === wait) {
        namespaceProofs.delete(client)
      }
    })
  }
  const result = await proof.wait(monotonicNow() + waitMs)
  return (
    result !== DEADLINE_PASSED &&
    result.ok &&
    result.value &&
    client.getAuthenticatedConnectionGeneration() === generation
  )
}

async function verifyPidNamespace(
  daemon: DaemonEndpointIdentity,
  platform: 'linux' | 'darwin',
  waitMs: number
) {
  try {
    if (platform === 'linux') {
      if (process.env[ORCAD_WSL_HOST_ENV] === '1' || (await isWslGuestProcessAsync())) {
        return false
      }
      const [self, ownNamespace, daemonNamespace, startedAtMs] = await Promise.all([
        readlink('/proc/self'),
        readlink('/proc/self/ns/pid'),
        readlink(`/proc/${daemon.pid}/ns/pid`),
        readProcessStartTimeMs(daemon.pid, platform)
      ])
      return (
        self === String(process.pid) &&
        ownNamespace === daemonNamespace &&
        startedAtMs !== null &&
        Math.abs(startedAtMs - daemon.startedAtMs) <= 1_500
      )
    }
    const addon = loadLibprocAddon()
    if (!addon || !isNativeReaderHealthy()) {
      return false
    }
    const rows = await readFreshNativeTable(
      addon,
      { command: false, pids: [daemon.pid] },
      registerNativeRequest(),
      monotonicNow() + Math.max(waitMs, NAMESPACE_PROBE_TIMEOUT_MS)
    )
    const row = Array.isArray(rows) ? rows.find((entry) => entry.pid === daemon.pid) : undefined
    if (!row) {
      return false
    }
    const startedAtMs = row.startSec * 1_000 + (row.startUsec ?? 0) / 1_000
    // The kernel starts the process before the daemon runtime's own clock begins.
    return Math.abs(startedAtMs - daemon.startedAtMs) <= 5_000
  } catch {
    return false
  }
}
