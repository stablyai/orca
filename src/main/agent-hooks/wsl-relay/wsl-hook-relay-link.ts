import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import {
  isAgentHookTarget,
  readAgentHookConsent
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  AGENT_HOOK_NOTIFICATION_METHOD,
  AGENT_HOOK_PANE_ROOT_METHOD
} from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { wslHookRelayConnectionId } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { CLAUDE_AGENT_VIEW_RELAY_METHOD } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import type { WslHookRelayManagerDeps } from './wsl-hook-relay-deps'

function resolveWslEnvelopeAgent(envelope: Record<string, unknown>): TuiAgent | null {
  const payload = envelope.payload
  const payloadAgent =
    payload !== null && typeof payload === 'object' && 'agentType' in payload
      ? payload.agentType
      : undefined
  if (isTuiAgent(payloadAgent)) {
    return payloadAgent
  }
  return isTuiAgent(envelope.source) ? envelope.source : null
}

export function isWslRelayAgentIngestAllowed(
  settings: AgentStatusHooksSettings,
  agent: TuiAgent
): boolean {
  if (!isAgentStatusHooksEnabledForAgent(settings, agent)) {
    return false
  }
  // Honor explicit per-agent decline even when guest defaults omit this computer's new-profile admission.
  return !isAgentHookTarget(agent) || readAgentHookConsent(settings, agent) !== 'declined'
}

export function isWslRelayEnvelopeIngestAllowed(
  envelope: Record<string, unknown>,
  settings: AgentStatusHooksSettings
): boolean {
  // Preserve explicit status-clear envelopes so disabled/declined agents cannot strand stale rows.
  if (envelope.statusUnavailable === true && envelope.payload === null) {
    return true
  }
  const agent = resolveWslEnvelopeAgent(envelope)
  return agent ? isWslRelayAgentIngestAllowed(settings, agent) : isAgentStatusHooksEnabled(settings)
}

export type WslRelayLinkOptions = {
  mux: SshChannelMultiplexer
  child: {
    kill: () => unknown
    on: (event: 'close', listener: () => void) => unknown
  }
  distro: string
  ingest: (envelope: Record<string, unknown>, connectionId: string) => void
  /** Read live hook and consent settings before admitting relayed envelopes. */
  managedHookSettings?: () => AgentStatusHooksSettings
  /** Runs before the link's first envelope: each link talks to a freshly started guest. */
  beginSession?: (connectionId: string) => void
  receiveClaudeAgentView?: (body: unknown) => unknown
  /** The guest's other requests, answered by the manager's own handlers. */
  requestHandlers: Pick<WslHookRelayManagerDeps, 'bindInterruptReconciliation' | 'resolvePaneRoot'>
  warn: (message: string) => void
  /** Notify once on mux or child death; a dead mux can otherwise silently discard hook events. */
  onDead: (reason: string) => void
}

export function wireWslRelayLink(options: WslRelayLinkOptions): void {
  const { mux, child, distro, ingest, warn, onDead } = options
  const connectionId = wslHookRelayConnectionId(distro)
  let dead = false
  options.beginSession?.(connectionId)
  mux.onRequest(CLAUDE_AGENT_VIEW_RELAY_METHOD, ({ body }) =>
    dead ? {} : (options.receiveClaudeAgentView?.(body) ?? {})
  )
  const { resolvePaneRoot, bindInterruptReconciliation } = options.requestHandlers
  mux.onRequest(AGENT_HOOK_PANE_ROOT_METHOD, ({ paneKey }) =>
    dead || typeof paneKey !== 'string' || !resolvePaneRoot
      ? {}
      : resolvePaneRoot(connectionId, distro, paneKey)
  )
  const unbindInterrupt = bindInterruptReconciliation?.(mux, connectionId, () => !dead)

  mux.onNotification((method, params) => {
    if (method !== AGENT_HOOK_NOTIFICATION_METHOD) {
      return
    }
    if (typeof (params as { paneKey?: unknown }).paneKey !== 'string') {
      return
    }
    if (!isWslRelayEnvelopeIngestAllowed(params, options.managedHookSettings?.())) {
      return
    }
    if (process.env.ORCA_WSL_HOOK_RELAY_DEBUG === '1') {
      const p = params as { paneKey?: string; payload?: { state?: string } }
      warn(
        `[agent-hooks] WSL relay envelope (${distro}): pane=${p.paneKey} state=${p.payload?.state ?? '?'}`
      )
    }
    // Revalidate identifiers and payload at ingest, just as for SSH relays.
    ingest(params, connectionId)
  })

  const die = (reason: string): void => {
    if (dead) {
      return
    }
    dead = true
    unbindInterrupt?.()
    mux.dispose()
    child.kill()
    onDead(reason)
  }
  mux.onDispose((reason) => die(`mux disposed (${reason})`))
  child.on('close', () => die('process exited'))
}
