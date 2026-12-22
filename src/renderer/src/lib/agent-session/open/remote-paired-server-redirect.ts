// Cross-host redirect resolution when a paired server points to one of its own pairings (2-host boomerang or 3-host).
import { toast } from 'sonner'
import { showAgentPaneUnavailable } from '@/components/terminal-pane/agent-status/stale-agent-row'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import type { StructuredSessionOpenResult } from '../../../../../shared/agent-session/view/open-structured-agent-session'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { StructuredSessionOpenFeedback } from './activate-ai-vault-structured-session'
import {
  openOnPairedServer,
  pairedServerName,
  pairedServerOpenText,
  pairedServerToAsk
} from './paired-server-open'

export type RemotePairedServerRedirect =
  | {
      kind: 'lookup'
      ownerEnvironmentId: string
      pairedServer: string
      peerFingerprint?: string
    }
  | {
      kind: 'terminal'
      ownerEnvironmentId: string
      handle: string
      pairedServer: string
      peerFingerprint?: string
    }

export type PairedOpenRedirect =
  | { kind: 'paired-server'; environmentId: string }
  | RemotePairedServerRedirect

/** When a paired server answers that a dispatch runs on one of its own pairings, capture the hop for client resolution. */
export function remotePairedServerRedirect(
  result: StructuredSessionOpenResult,
  owner: RuntimeClientTarget
): RemotePairedServerRedirect | undefined {
  if (owner.kind !== 'environment') {
    return undefined
  }
  if (
    result.kind === 'failed' &&
    result.failure.reason === 'unknown' &&
    result.failure.pairedServer
  ) {
    return {
      kind: 'lookup',
      ownerEnvironmentId: owner.environmentId,
      pairedServer: result.failure.pairedServer,
      peerFingerprint: result.failure.pairedServerFingerprint
    }
  }
  if (
    result.kind === 'terminal' &&
    typeof result.environmentId === 'string' &&
    result.environmentId
  ) {
    return {
      kind: 'terminal',
      ownerEnvironmentId: owner.environmentId,
      handle: result.handle,
      pairedServer: result.environmentId,
      peerFingerprint: result.peerFingerprint
    }
  }
  return undefined
}

/** Decides whether an open answer should hop once to another host (local -> paired, or remote -> local/paired). */
export function selectPairedOpenRedirect(
  result: StructuredSessionOpenResult,
  owner: RuntimeClientTarget,
  recordedServer?: string
): PairedOpenRedirect | undefined {
  const localPaired = pairedServerToAsk(result, owner, recordedServer)
  if (localPaired) {
    return { kind: 'paired-server', environmentId: localPaired }
  }
  return remotePairedServerRedirect(result, owner)
}

type ResolvedRemotePeerTarget =
  | { kind: 'local' }
  | { kind: 'environment'; environmentId: string }
  | { kind: 'probe-local' }
  | { kind: 'elsewhere' }

export async function readLocalPeerFingerprint(signal?: AbortSignal): Promise<string | undefined> {
  try {
    const status = await callRuntimeRpc<RuntimeStatus>(
      { kind: 'local' },
      'status.get',
      undefined,
      signal ? { signal } : undefined
    )
    return status?.peerFingerprint || undefined
  } catch {
    return undefined
  }
}

async function resolveRemotePeerTarget(
  ownerEnvironmentId: string,
  peerFingerprint: string | undefined,
  signal?: AbortSignal
): Promise<ResolvedRemotePeerTarget> {
  if (!peerFingerprint) {
    return { kind: 'probe-local' }
  }
  // Check local first so a boomerang back to this computer never bounces over a self-pairing.
  const localFingerprint = await readLocalPeerFingerprint(signal)
  if (localFingerprint && localFingerprint === peerFingerprint) {
    return { kind: 'local' }
  }
  const { runtimeEnvironments } = useAppStore.getState()
  const matched = runtimeEnvironments.find(
    (environment) =>
      environment.id !== ownerEnvironmentId && environment.peerFingerprint === peerFingerprint
  )
  if (matched) {
    return { kind: 'environment', environmentId: matched.id }
  }
  // If local identity could not be read, fall back to a local probe instead of misreporting elsewhere.
  return !localFingerprint && !signal?.aborted ? { kind: 'probe-local' } : { kind: 'elsewhere' }
}

/** Runs one paired redirect hop (local -> server or server -> local/third server) with single-hop enforcement. */
export async function followPairedOpenRedirect(
  redirect: PairedOpenRedirect,
  agent: string | undefined,
  base: StructuredSessionOpenFeedback,
  open: (
    host: RuntimeClientTarget,
    feedback: StructuredSessionOpenFeedback
  ) => Promise<StructuredSessionOpenResult>,
  options: { current: () => boolean; signal?: AbortSignal }
): Promise<StructuredSessionOpenResult> {
  const isCurrent = () => options.current() && !options.signal?.aborted
  if (!isCurrent()) {
    return { kind: 'superseded' }
  }
  if (redirect.kind === 'paired-server') {
    return openOnPairedServer(redirect.environmentId, agent, base, open)
  }
  const failed = { kind: 'failed', failure: { reason: 'unknown', beforeEffects: true } } as const
  const ownerName = pairedServerName(redirect.ownerEnvironmentId) ?? redirect.ownerEnvironmentId
  const target = await resolveRemotePeerTarget(
    redirect.ownerEnvironmentId,
    redirect.peerFingerprint,
    options.signal
  )
  if (!isCurrent()) {
    return { kind: 'superseded' }
  }
  if (redirect.kind === 'terminal') {
    if (target.kind === 'local') {
      return { kind: 'terminal', handle: redirect.handle, environmentId: null }
    }
    if (target.kind === 'environment') {
      return { kind: 'terminal', handle: redirect.handle, environmentId: target.environmentId }
    }
    toast.error(pairedServerOpenText.elsewhere(ownerName, agent))
    return failed
  }
  if (target.kind === 'environment') {
    return openOnPairedServer(target.environmentId, agent, base, open)
  }
  if (target.kind === 'local') {
    const opened = await open({ kind: 'local' }, base)
    return opened.kind === 'terminal' && opened.environmentId === undefined
      ? { ...opened, environmentId: null }
      : opened
  }
  if (target.kind === 'probe-local') {
    // Older hosts or unreadable local status: probe local once without double-toasting ended/gone/unknown.
    const opened = await open(
      { kind: 'local' },
      {
        ...base,
        notLocated: () => undefined,
        ended: undefined,
        gone: () => undefined,
        terminalGone: () => undefined
      }
    )
    if (!isCurrent()) {
      return { kind: 'superseded' }
    }
    if (opened.kind === 'terminal') {
      return opened.environmentId === undefined ? { ...opened, environmentId: null } : opened
    }
    if (opened.kind === 'failed' && opened.failure.reason === 'unknown') {
      toast.error(pairedServerOpenText.elsewhere(ownerName, agent))
      return failed
    }
    if (opened.kind === 'failed' && opened.failure.reason === 'gone') {
      if (base.ended) {
        base.ended(agent)
      } else if (opened.failure.surface === 'terminal') {
        ;(base.terminalGone ?? showAgentPaneUnavailable)()
      } else {
        base.gone(agent)
      }
    }
    return opened
  }
  toast.error(pairedServerOpenText.elsewhere(ownerName, agent))
  return failed
}
