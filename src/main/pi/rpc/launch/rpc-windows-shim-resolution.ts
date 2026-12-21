import { win32 } from 'node:path'
import { resolveWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'
import { hasExplicitTuiLaunchCommand } from '../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { normalizeWindowsPathSegmentKey } from '../../../../shared/shell/launch/windows-path-budget'
import { managedAgentCommandFor } from '../../../managed-agent-cli/managed-agent-cli-registry'
import type {
  StructuredAgentCommand,
  StructuredAgentCommandSettings
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { withWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'

/** Ensure a Windows .cmd/.bat Pi shim selected via discovery PATH can locate Node under the bounded child PATH. */
export function resolveDiscoveryWindowsPiShim(
  resolved: StructuredAgentCommand,
  env: Readonly<Record<string, string>>,
  commandSettings: StructuredAgentCommandSettings = {}
): StructuredAgentCommand {
  if (
    process.platform !== 'win32' ||
    hasExplicitTuiLaunchCommand(commandSettings, 'pi') ||
    !win32.isAbsolute(resolved.command) ||
    !/\.(cmd|bat)$/i.test(resolved.command)
  ) {
    return resolved
  }
  const discoveryEnv = withWindowsDiscoveryPath(env, 'win32')
  if (!discoveryEnv || discoveryEnv === env) {
    return resolved
  }
  if (resolveWindowsCmdShim(resolved.command, env)) {
    return resolved
  }
  const discoveryShim = resolveWindowsCmdShim(resolved.command, discoveryEnv)
  if (discoveryShim && !discoveryShim.env) {
    return {
      command: discoveryShim.program,
      prefixArgs: [...discoveryShim.prefixArgs, ...resolved.prefixArgs]
    }
  }
  const shimDirKey = normalizeWindowsPathSegmentKey(win32.dirname(resolved.command))
  const childPath = env.PATH ?? env.Path ?? ''
  const inChildPath = childPath
    .split(';')
    .some((entry) => entry.trim() && normalizeWindowsPathSegmentKey(entry) === shimDirKey)
  if (!inChildPath || discoveryShim) {
    const managed = managedAgentCommandFor('pi')
    if (managed) {
      return { command: managed, prefixArgs: [] }
    }
  }
  return resolved
}
