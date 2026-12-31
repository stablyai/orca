import { parseHookEnvelope } from '#shared/agent-hook-listener/hook-envelope'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import type { HookRootEvidenceReader } from '#shared/agent-hook-listener/presence/hook-process-root-evidence'
import { readAgentProcessIdentity } from '#shared/agent-status/process/agent-process-presence'
import { getPtyIdForPaneKey } from '../../pty/pane/key-state'
import { ptyIncarnationById } from '../../providers/pty/ownership-state'
import type { CodexExitWait } from '../../daemon/protocol/daemon-rpc-contract'

let readRoot: HookRootEvidenceReader | undefined
export function setCodexExitRootReader(reader: HookRootEvidenceReader): void {
  readRoot = reader
}

const exits = new Map<string, { until: number; wait: CodexExitWait; current: () => boolean }>()
const observed = new WeakSet<object>()

export async function observeCodexExit(
  state: HookListenerState,
  body: unknown,
  env: string
): Promise<void> {
  if (
    process.platform !== 'darwin' ||
    process.env.ORCA_CODEX_SESSION_END_OBSERVER !== '1' ||
    !readRoot
  ) {
    return
  }
  const envelope = parseHookEnvelope(state, 'codex', body, env)
  if (envelope?.eventName !== 'SessionEnd') {
    return
  }
  const { paneKey, worktreeId, record, hookPayloadRecord: payload } = envelope
  const owner = state.lastStatusByPaneKey.get(paneKey)
  const sender = readAgentProcessIdentity(record.agentProcess)
  const id = getPtyIdForPaneKey(paneKey)
  const incarnation = id && ptyIncarnationById.get(id)
  if (
    !id ||
    !incarnation ||
    !sender ||
    sender.platform !== 'darwin' ||
    payload.agent_id ||
    owner?.connectionId !== null ||
    owner.payload.agentType !== 'codex' ||
    !owner.providerSession?.id ||
    owner.providerSession.id !== payload.session_id ||
    owner.launchToken !== envelope.launchToken
  ) {
    return
  }
  if (observed.has(owner)) {
    return
  }
  const until = performance.now() + 3000
  const proof = await readRoot({
    paneKey,
    worktreeId,
    agent: 'codex',
    process: sender,
    signal: AbortSignal.timeout(1000)
  })
  if (
    proof?.verdict !== 'root' ||
    proof.binding !== incarnation ||
    getPtyIdForPaneKey(paneKey) !== id ||
    ptyIncarnationById.get(id) !== incarnation ||
    state.lastStatusByPaneKey.get(paneKey)?.providerSession?.id !== payload.session_id ||
    exits.get(id)?.wait.incarnation === incarnation ||
    performance.now() >= until
  ) {
    return
  }
  observed.add(owner)
  const current = () => {
    const latest = state.lastStatusByPaneKey.get(paneKey)
    return (
      !latest ||
      (latest.providerSession?.id === payload.session_id &&
        latest.launchToken === envelope.launchToken)
    )
  }
  const entry = {
    until,
    current,
    wait: {
      incarnation,
      pid: sender.pid,
      startTime: sender.startTime,
      deadline: Date.now() + Math.floor(until - performance.now())
    }
  }
  exits.set(id, entry)
  setTimeout(() => {
    if (exits.get(id) === entry) {
      exits.delete(id)
    }
  }, until - performance.now()).unref()
}

export function codexExitWait(id: string): CodexExitWait | undefined {
  const entry = exits.get(id)
  if (
    !entry ||
    !entry.current() ||
    entry.until <= performance.now() ||
    entry.wait.incarnation !== ptyIncarnationById.get(id)
  ) {
    return
  }
  return entry.wait
}
