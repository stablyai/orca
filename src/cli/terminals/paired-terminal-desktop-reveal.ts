import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  RuntimeTerminalFocus,
  RuntimeTerminalShow
} from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { TERMINAL_CLIENT_FOCUS_RUNTIME_CAPABILITY } from '../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import type { RuntimeTerminalReveal } from '../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveEnvironment } from '../runtime/pairing/environments'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'

/** When a paired server did not confirm showing a terminal, ask this machine's desktop app to reveal it. */
export async function revealPairedTerminalOnLocalDesktop(
  client: RuntimeClient,
  handle: string
): Promise<boolean> {
  if (!client.environmentSelector) {
    return false
  }
  try {
    const environment = await resolveEnvironment(client.userDataPath, client.environmentSelector)
    const { terminal } = (
      await client.call<{ terminal: RuntimeTerminalShow }>('terminal.show', { terminal: handle })
    ).result
    const desktop = new RuntimeClient(client.userDataPath, undefined, null, null)
    const revealed = await desktop.call<{ reveal: RuntimeTerminalReveal }>('terminal.reveal', {
      worktreeId: terminal.worktreeId,
      tabId: terminal.tabId,
      leafId: terminal.leafId,
      executionHostId: toRuntimeExecutionHostId(environment.id)
    })
    return revealed.result.reveal.navigated
  } catch {
    return false
  }
}

/** Resolves a paired server's terminal and asks a client connected to this host (`--on-client`) to reveal it. */
export async function revealPairedTerminalOnClient(
  client: RuntimeClient,
  handle: string,
  onClient: string
): Promise<RuntimeRpcSuccess<{ focus: RuntimeTerminalFocus }>> {
  if (!client.environmentSelector) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Remote terminal switch requires a configured --environment.'
    )
  }
  const environment = await resolveEnvironment(client.userDataPath, client.environmentSelector)
  const [showResponse, remoteStatus] = await Promise.all([
    client.call<{ terminal: RuntimeTerminalShow }>('terminal.show', { terminal: handle }),
    readReachableCliStatus(client).catch(() => null)
  ])
  const { terminal } = showResponse.result

  const local = new RuntimeClient(client.userDataPath, undefined, null, null)
  const localStatus = await readReachableCliStatus(local)
  if (!localStatus.result.runtime.reachable) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      'Orca could not verify --on-client support on this host. Wait for Orca to become reachable and retry.'
    )
  }
  if (
    localStatus.result.runtime.capabilities?.includes(TERMINAL_CLIENT_FOCUS_RUNTIME_CAPABILITY) !==
    true
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host does not support `terminal switch --on-client`. Update or restart Orca on this host and retry.'
    )
  }
  const targetRuntimeId =
    showResponse._meta?.runtimeId ||
    remoteStatus?.result.runtime.runtimeId ||
    environment.runtimeId ||
    undefined
  const revealed = await local.call<{ reveal: RuntimeTerminalReveal }>(
    'terminal.reveal',
    {
      worktreeId: terminal.worktreeId,
      tabId: terminal.tabId,
      ...(terminal.leafId ? { leafId: terminal.leafId } : {}),
      executionHostId: toRuntimeExecutionHostId(environment.id),
      terminal: handle,
      onClient,
      ...(targetRuntimeId ? { targetRuntimeId } : {}),
      environmentName: environment.name,
      environmentId: environment.id
    },
    { preflightRuntimeId: localStatus.result.runtime.runtimeId }
  )
  return {
    id: revealed.id,
    ok: true,
    _meta: revealed._meta,
    result: {
      focus: {
        handle,
        worktreeId: terminal.worktreeId,
        tabId: terminal.tabId,
        navigated: revealed.result.reveal.navigated,
        ...(revealed.result.reveal.client ? { client: revealed.result.reveal.client } : {})
      }
    }
  }
}
