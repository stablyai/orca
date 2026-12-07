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

/** Runs the system-browser open of a forwarded address and resolves the URL it opened, or null when
 *  none opened. A link open's gate skips a superseded open and settles the link from the result. */
export type ForwardedOpenGate = (open: () => Promise<string | null>) => Promise<string | null>

const ungated: ForwardedOpenGate = (open) => open()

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
    ? async () => {
        await openServerLoopbackInSystemBrowser(url, target.environmentId, worktreeId)
      }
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
  worktreeId: string | null | undefined,
  /** Wraps the forwarded address's open; a link open passes one that admits and settles it. */
  openSystem: ForwardedOpenGate = ungated
): Promise<boolean> {
  const port = remoteUrlPort(rawUrl)
  if (port === null) {
    return false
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
    return false
  }
  const sshTargetId = serverSshForwardTargetId(environmentId)
  if (sshTargetId) {
    return openSshTargetLoopback(rawUrl, port, sshTargetId, host, openSystem)
  }
  const api = window.api.runtimeEnvironments.portForwards
  let supported = false
  if (api) {
    try {
      supported = await runtimeEnvironmentSupportsCapability(
        environmentId,
        NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
      )
    } catch (error) {
      // An unreachable server is not an old one: "Update Orca" would mislead.
      console.error(`Failed to check port forwarding capability for ${host}:`, error)
      showPortForwardFailure(port, host, readIpcErrorMessage(error))
      return false
    }
  }
  if (!api || !supported) {
    toast.error(
      translate(
        'auto.lib.workspace.ports.serverPortForward.updateServer',
        "Couldn't forward port {{port}} from {{host}}. Update Orca on {{host}} and try again.",
        { port, host }
      )
    )
    return false
  }
  // Main verifies the tunnel attaches, so a listed forward whose server is gone is never opened.
  return openThroughEnsuredForward(
    rawUrl,
    port,
    host,
    'paired',
    () => api.ensure({ environmentId, remotePort: port, verify: true }),
    openSystem
  )
}

/** Opens an SSH host's localhost URL in the system browser through a forward of its port, starting
 *  one first when needed. Never opens this computer's own localhost. Call only from a person's gesture. */
export async function openSshLoopbackInSystemBrowser(
  rawUrl: string,
  targetId: string,
  /** Wraps the forwarded address's open; a link open passes one that admits and settles it. */
  openSystem: ForwardedOpenGate = ungated
): Promise<boolean> {
  const port = remoteUrlPort(rawUrl)
  if (port === null) {
    return false
  }
  const host = selectExecutionHostDisplayLabel(
    useAppStore.getState(),
    toSshExecutionHostId(targetId)
  )
  return openSshTargetLoopback(rawUrl, port, targetId, host, openSystem)
}

/** Resolves whether an address reached `openSystem`. */
async function openSshTargetLoopback(
  rawUrl: string,
  port: number,
  targetId: string,
  host: string,
  openSystem: ForwardedOpenGate
): Promise<boolean> {
  const ensure = window.api.ssh?.ensurePortForward
  if (ensure && sshForwardsPorts(targetId)) {
    // Main reuses a forward only while it still rides the live connection.
    return openThroughEnsuredForward(
      rawUrl,
      port,
      host,
      'ssh',
      () => ensure({ targetId, remotePort: port }),
      openSystem
    )
  }
  const known = forwardedTargetForRemoteUrl(
    rawUrl,
    useAppStore.getState().portForwardsByConnection[targetId] ?? []
  )
  if (known) {
    await openSystem(() => openForwardedUrlInSystemBrowser(known.url, known.forward, 'ssh'))
    return true
  }
  toast.error(
    translate(
      'auto.lib.workspace.ports.serverPortForward.useSshPorts',
      "Couldn't forward port {{port}} from {{host}}. Forward it in Ports, then try again.",
      { port, host }
    )
  )
  return false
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
  ensure: () => Promise<{ entry: PortForwardEntry; created: boolean }>,
  openSystem: ForwardedOpenGate
): Promise<boolean> {
  let target: { url: string; forward: PortForwardEntry } | null
  let created: boolean
  try {
    const result = await ensure()
    target = forwardedTargetForRemoteUrl(rawUrl, [result.entry])
    created = result.created
  } catch (error) {
    console.error(`Failed to forward port ${port} from ${host}:`, error)
    showPortForwardFailure(port, host, readIpcErrorMessage(error))
    return false
  }
  if (!target) {
    showPortForwardFailure(port, host)
    return false
  }
  const opened = await openSystem(() =>
    openForwardedUrlInSystemBrowser(target.url, target.forward, forwardKind)
  )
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
  return true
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
