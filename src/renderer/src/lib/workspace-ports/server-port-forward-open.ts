import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { PortForwardEntry } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { isLoopbackBrowserUrl } from '../../../../shared/browser/navigation/loopback-browser-url'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RestoredPortForwardMove } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-port-forward-channel'
import { forwardedTargetForRemoteUrl } from './workspace-port-urls'
import { openForwardedUrlInSystemBrowser } from './forwarded-url-system-browser-open'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import {
  serverForwardsPorts,
  serverSshForwardTargetId,
  sshForwardsPorts,
  workspaceRunsOnServer
} from './server-port-forward-support'

/** How a port's URL opens in the system browser; null when only Orca's browser on its host reaches it.
 *  `worktreeId` names the workspace a workspace port belongs to; the server's own listeners have none. */
export function portSystemBrowserOpener(
  url: string,
  target: RuntimeClientTarget,
  worktreeId: string | null
): (() => Promise<void>) | null {
  if (target.kind === 'local') {
    return () => openSystemHttpLink(url)
  }
  // A paired server's localhost reaches the system browser only through a forward of its port.
  return serverForwardsPorts(target.environmentId) &&
    isLoopbackBrowserUrl(url) &&
    (worktreeId === null || workspaceRunsOnServer(target.environmentId, worktreeId))
    ? () => openServerLoopbackInSystemBrowser(url, target.environmentId, worktreeId)
    : null
}

/**
 * Opens a paired server's localhost URL in the system browser through a forward of its port,
 * starting one first when needed. Never opens this computer's own localhost. Call only from a
 * person's gesture: it is the only way a forward starts without the Forward dialog.
 */
export async function openServerLoopbackInSystemBrowser(
  rawUrl: string,
  environmentId: string,
  /** The workspace the link or page belongs to; null for the server's own listeners. */
  worktreeId: string | null | undefined
): Promise<void> {
  const port = remoteUrlPort(rawUrl)
  if (port === null) {
    return
  }
  const state = useAppStore.getState()
  const host = selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environmentId))
  // A workspace on an SSH host or WSL distro the server reaches has another localhost than the server's.
  if (worktreeId !== null && !workspaceRunsOnServer(environmentId, worktreeId)) {
    toast.error(
      translate(
        'auto.lib.workspace.ports.serverPortForward.otherMachine',
        "Couldn't forward port {{port}}: this workspace doesn't run on {{host}} itself.",
        { port, host }
      )
    )
    return
  }
  const sshTargetId = serverSshForwardTargetId(environmentId)
  if (sshTargetId) {
    const sshResult = await tryOpenSshTargetLoopback(rawUrl, port, sshTargetId, host)
    if (sshResult.outcome === 'opened') {
      return
    }
    // Fall back to the paired server's own forward tunnel when SSH forwarding cannot start.
    const pairedResult = await tryOpenPairedServerLoopback(rawUrl, port, environmentId, host)
    if (pairedResult.outcome === 'opened') {
      return
    }
    if (sshResult.outcome === 'unavailable' && pairedResult.outcome === 'unsupported') {
      toast.error(
        translate(
          'auto.lib.workspace.ports.serverPortForward.useSshPorts',
          "Couldn't forward port {{port}} from {{host}}. Forward it in Ports, then try again.",
          { port, host }
        )
      )
      return
    }
    showPortForwardFailure(port, host, pairedResult.detail ?? sshResult.detail)
    return
  }
  const pairedResult = await tryOpenPairedServerLoopback(rawUrl, port, environmentId, host)
  if (pairedResult.outcome === 'unsupported') {
    toast.error(
      translate(
        'auto.lib.workspace.ports.serverPortForward.updateServer',
        "Couldn't forward port {{port}} from {{host}}. Update Orca on {{host}} and try again.",
        { port, host }
      )
    )
    return
  }
  if (pairedResult.outcome === 'failed') {
    showPortForwardFailure(port, host, pairedResult.detail)
  }
}

/** Opens an SSH host's localhost URL in the system browser through a forward of its port, starting
 *  one first when needed. Never opens this computer's own localhost. Call only from a person's gesture. */
export async function openSshLoopbackInSystemBrowser(
  rawUrl: string,
  targetId: string
): Promise<void> {
  const port = remoteUrlPort(rawUrl)
  if (port === null) {
    return
  }
  const host = selectExecutionHostDisplayLabel(
    useAppStore.getState(),
    toSshExecutionHostId(targetId)
  )
  const result = await tryOpenSshTargetLoopback(rawUrl, port, targetId, host)
  if (result.outcome === 'unavailable') {
    toast.error(
      translate(
        'auto.lib.workspace.ports.serverPortForward.useSshPorts',
        "Couldn't forward port {{port}} from {{host}}. Forward it in Ports, then try again.",
        { port, host }
      )
    )
    return
  }
  if (result.outcome === 'failed') {
    showPortForwardFailure(port, host, result.detail)
  }
}

type ForwardOpenAttempt =
  | { outcome: 'opened' }
  | { outcome: 'unavailable' | 'unsupported'; detail?: undefined }
  | { outcome: 'failed'; detail?: string }

async function tryOpenPairedServerLoopback(
  rawUrl: string,
  port: number,
  environmentId: string,
  host: string
): Promise<ForwardOpenAttempt> {
  const api = window.api.runtimeEnvironments.portForwards
  if (!api) {
    const known = forwardedTargetForRemoteUrl(
      rawUrl,
      useAppStore.getState().portForwardsByConnection[environmentId] ?? []
    )
    if (known) {
      await openForwardedUrlInSystemBrowser(known.url, known.forward, 'paired')
      return { outcome: 'opened' }
    }
    return { outcome: 'unsupported' }
  }
  let supported: boolean
  try {
    supported = await runtimeEnvironmentSupportsCapability(
      environmentId,
      NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
    )
  } catch (error) {
    console.error(`Failed to check port forwarding capability for ${host}:`, error)
    return { outcome: 'failed', detail: readIpcErrorMessage(error) }
  }
  if (!supported) {
    return { outcome: 'unsupported' }
  }
  return openThroughEnsuredForward(rawUrl, port, host, 'paired', () =>
    api.ensure({ environmentId, remotePort: port, verify: true })
  )
}

async function tryOpenSshTargetLoopback(
  rawUrl: string,
  port: number,
  targetId: string,
  host: string
): Promise<ForwardOpenAttempt> {
  const ensure = window.api.ssh?.ensurePortForward
  if (!ensure || !sshForwardsPorts(targetId)) {
    const known = forwardedTargetForRemoteUrl(
      rawUrl,
      useAppStore.getState().portForwardsByConnection[targetId] ?? []
    )
    if (known) {
      await openForwardedUrlInSystemBrowser(known.url, known.forward, 'ssh')
      return { outcome: 'opened' }
    }
    return { outcome: 'unavailable' }
  }
  return openThroughEnsuredForward(rawUrl, port, host, 'ssh', () =>
    ensure({ targetId, remotePort: port })
  )
}

function remoteUrlPort(rawUrl: string): number | null {
  try {
    const url = new URL(rawUrl)
    return Number(url.port) || (url.protocol === 'https:' ? 443 : 80)
  } catch {
    return null
  }
}

async function openThroughEnsuredForward(
  rawUrl: string,
  port: number,
  host: string,
  forwardKind: 'ssh' | 'paired',
  ensure: () => Promise<{ entry: PortForwardEntry; created: boolean }>
): Promise<ForwardOpenAttempt> {
  let target: { url: string; forward: PortForwardEntry } | null
  let created: boolean
  try {
    const result = await ensure()
    target = forwardedTargetForRemoteUrl(rawUrl, [result.entry])
    created = result.created
  } catch (error) {
    console.error(`Failed to forward port ${port} from ${host}:`, error)
    return { outcome: 'failed', detail: readIpcErrorMessage(error) }
  }
  if (!target) {
    return { outcome: 'failed' }
  }
  const opened = await openForwardedUrlInSystemBrowser(target.url, target.forward, forwardKind)
  if (opened && created) {
    toast.success(
      translate(
        'auto.lib.workspace.ports.serverPortForward.forwarded',
        'Forwarded port {{port}} from {{host}}',
        { port, host }
      ),
      {
        description: translate(
          'auto.lib.workspace.ports.serverPortForward.opened',
          'Opened {{address}} in your default browser.',
          { address: new URL(opened).host }
        )
      }
    )
  }
  return { outcome: 'opened' }
}

function showPortForwardFailure(port: number, host: string, detail?: string): void {
  toast.error(
    translate(
      'auto.lib.workspace.ports.serverPortForward.failed',
      "Couldn't forward port {{port}} from {{host}}. Check the connection and try again.",
      { port, host }
    ),
    detail ? { description: detail } : undefined
  )
}

/** Tells the person once that a forward restored after a restart listens on another port here. */
export async function announceRestoredPortForwardMoves(
  moves: readonly RestoredPortForwardMove[]
): Promise<void> {
  if (moves.length === 0) {
    return
  }
  // A restore can land before this window has loaded its server list; main's list has the names.
  const known = new Set(useAppStore.getState().runtimeEnvironments?.map((env) => env.id))
  const savedNames = moves.every((move) => known.has(move.environmentId))
    ? new Map<string, string>()
    : new Map(
        (await window.api.runtimeEnvironments.list().catch(() => [])).map(
          (env): [string, string] => [env.id, env.name]
        )
      )
  for (const move of moves) {
    const host =
      savedNames.get(move.environmentId) ??
      selectExecutionHostDisplayLabel(
        useAppStore.getState(),
        toRuntimeExecutionHostId(move.environmentId)
      )
    toast.info(
      translate(
        'auto.lib.workspace.ports.serverPortForward.restoredMoved',
        'Forwarded port {{port}} from {{host}} to localhost:{{localPort}}',
        { port: move.remotePort, host, localPort: move.localPort }
      ),
      {
        description: translate(
          'auto.lib.workspace.ports.serverPortForward.restoredMovedReason',
          'localhost:{{previousPort}} is in use on this computer.',
          { previousPort: move.previousLocalPort }
        )
      }
    )
  }
}
