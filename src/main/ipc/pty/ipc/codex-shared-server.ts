import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { getPtyIpc } from '../../../runtime/terminal/pty/pty-host-bindings'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import {
  findPaneCodexOnSharedServer,
  resolveCodexPaneHome
} from '../../../codex/configuration/shared-server/codex-shared-server-pane'
import {
  disableCodexSharedServerAutoStart,
  stopCodexSharedServer
} from '../../../codex/configuration/shared-server/codex-shared-server-fix'
import { getLegacyDaemonAdapters } from '../../../daemon/providers/lifecycle/daemon-provider-routing'
import {
  CODEX_FISH_SHELL_FUNCTION_DAEMON_PROTOCOL_VERSION,
  CODEX_NO_DAEMON_SHELL_LAUNCH_DAEMON_PROTOCOL_VERSION
} from '../../../daemon/protocol/daemon-protocol-version'
import type { CodexSharedServerStatus } from '../../../../shared/agent-launch/startup/codex-shared-server-command'
import { ptyOwnership } from '../../../providers/pty/ownership-state'
import { isPromptEditorOpen } from '../../../providers/foreground/prompt-editor'
import { getProviderForPty, hasPtyProviderForInspection } from '../../../providers/pty/registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

// Wrapper availability depends on shell and daemon version; cmd.exe and unknown shells have none.
const CODEX_SHELL_FUNCTION_PROTOCOL_BY_SHELL: ReadonlyMap<string, number> = new Map([
  ['zsh', CODEX_NO_DAEMON_SHELL_LAUNCH_DAEMON_PROTOCOL_VERSION],
  ['bash', CODEX_NO_DAEMON_SHELL_LAUNCH_DAEMON_PROTOCOL_VERSION],
  ['powershell', CODEX_NO_DAEMON_SHELL_LAUNCH_DAEMON_PROTOCOL_VERSION],
  ['pwsh', CODEX_NO_DAEMON_SHELL_LAUNCH_DAEMON_PROTOCOL_VERSION],
  ['fish', CODEX_FISH_SHELL_FUNCTION_DAEMON_PROTOCOL_VERSION]
])

type Deps = { getLocalPtyProviderStartupPromise: () => Promise<void> | undefined }
type LocalPaneArgs = { id: string; afterMs?: number }

async function findLocalPaneRootPid(deps: Deps, id: unknown): Promise<number | null> {
  // WSL/SSH Codex state belongs to the execution host.
  if (
    typeof id !== 'string' ||
    isRemoteRuntimePtyId(id) ||
    parseAppSshPtyId(id) ||
    (ptyOwnership.get(id) ?? LOCAL_EXECUTION_HOST_ID) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return null
  }
  // Restored daemon IDs are not owned by the pre-swap provider.
  await deps.getLocalPtyProviderStartupPromise()
  if (!hasPtyProviderForInspection(id)) {
    return null
  }
  const session = (await getProviderForPty(id).listProcesses()).find(
    (candidate) => candidate.id === id
  )
  return session?.rootProcessId !== undefined && !session.wslDistro ? session.rootProcessId : null
}

function handleLocalPane<T>(
  deps: Deps,
  channel: string,
  run: (id: string, rootPid: number, args: LocalPaneArgs) => Promise<T>,
  refused: T
): void {
  getPtyIpc().handle(channel, async (_event, args: LocalPaneArgs): Promise<T> => {
    try {
      const rootPid = await findLocalPaneRootPid(deps, args?.id)
      return rootPid === null ? refused : await run(args.id, rootPid, args)
    } catch {
      return refused
    }
  })
}

async function readPaneSharedServerStatus(
  id: string,
  rootPid: number
): Promise<CodexSharedServerStatus> {
  const codex = await findPaneCodexOnSharedServer(id, rootPid)
  if (!codex) {
    return { joined: false }
  }
  const shellFunctionProtocol = CODEX_SHELL_FUNCTION_PROTOCOL_BY_SHELL.get(codex.shell ?? '')
  const openedBeforeWrapper =
    shellFunctionProtocol !== undefined &&
    getLegacyDaemonAdapters(getProviderForPty(id)).some(
      (adapter) => adapter.hasPty(id) && adapter.protocolVersion < shellFunctionProtocol
    )
  return { joined: true, openedBeforeWrapper }
}

/** Runs a fix command against the pane's own CODEX_HOME, never a guessed one. */
function runForPaneHome(fix: (codexHome: string) => Promise<boolean>) {
  return async (id: string): Promise<boolean> => {
    const codexHome = resolveCodexPaneHome(id)
    return codexHome ? await fix(codexHome) : false
  }
}

// Only visible Codex panes request this argv read; keep it off cadence polling.
export function installPtyCodexSharedServerIpcHandler(deps: Deps): void {
  handleLocalPane(deps, 'pty:isCodexOnSharedServer', readPaneSharedServerStatus, { joined: false })
  handleLocalPane(
    deps,
    'pty:isPromptEditorOpen',
    (_id, pid, args) =>
      isPromptEditorOpen(pid, typeof args?.afterMs === 'number' ? args.afterMs : undefined),
    false
  )
  handleLocalPane(
    deps,
    'pty:disableCodexSharedServerAutoStart',
    runForPaneHome(disableCodexSharedServerAutoStart),
    false
  )
  handleLocalPane(deps, 'pty:stopCodexSharedServer', runForPaneHome(stopCodexSharedServer), false)
}
