import { join } from 'node:path'
import {
  getPiSubagentRosterEventSourceLines,
  getPiSubagentSnapshotSourceLines,
  rosterSubscriptionLines
} from '../../managed-extensions/agent-status/agent-status-subagent-roster-source'
import { piTitlebarExtensionService } from '../../managed-extensions/titlebar-extension-service'
import type { PiRpcLaunchPartDeps } from './rpc-launch-resolution'
import { writePiExtensionFile } from './pi-extension-file'

export type PiExtensionPolicy = { managed: boolean; rosterFallback: boolean }

// Keep launches without a fallback synchronous, including managed refreshes.
export function preparePiChatRoster(
  deps: PiRpcLaunchPartDeps,
  accountDirectory: string
): Promise<string | undefined> | undefined {
  const policy = deps.extensionPolicy?.()
  const managed = policy?.managed
    ? piTitlebarExtensionService.installManagedExtensions(accountDirectory, 'pi')
    : undefined
  if (!policy?.rosterFallback || managed?.statusExtensionPath) {
    return undefined
  }
  return writePiExtensionFile(
    join(deps.dataDirectory, 'pi-native-chat'),
    'orca-subagents.ts',
    getPiChatRosterExtensionSource()
  ).catch((error) => {
    deps.logger?.warn('Pi chat starts without its subagent roster', {
      scope: 'pi-subagents',
      error
    })
    return undefined
  })
}

// All factories have run by session_start, including managed files from older installs.
function getPiChatRosterExtensionSource(): string {
  return [
    'function isOmpRuntime(): boolean { return false }',
    ...getPiSubagentSnapshotSourceLines(),
    'export default function (pi): void {',
    '  if (!process.env.ORCA_STRUCTURED_SESSION || !pi.events?.on) return',
    '  const home = globalThis as { __orcaPiSubagents?: SubagentRoster }',
    "  pi.on('session_start', (_event, ctx) => {",
    '    if (home.__orcaPiSubagents?.onEvent || pi.events.__orcaPiSubagentsHeard) return',
    '    const roster = (home.__orcaPiSubagents ??= { active: new Set<string>(), waiting: false })',
    '    subagentRoster = roster',
    '    subscribe(pi.events, roster)',
    '    if (roster.exited?.size && roster.runnerExitCheck == null) roster.onRunnerExitSettled?.()',
    '    captureNativeChatUi(ctx)',
    '    if (roster.active.size) nativeChatRosterChanged()',
    '  })',
    // The callback is the live claim across Pi's per-extension wrappers. Reload retains only run state.
    "  pi.on('session_shutdown', (event) => {",
    '    const roster = home.__orcaPiSubagents',
    '    if (!roster) return',
    '    roster.onEvent = roster.onRunnerExit = roster.onRunnerExitSettled = undefined',
    "    if (event?.reason === 'reload' || roster !== subagentRoster) return",
    '    if (roster.runnerExitCheck != null) clearTimeout(roster.runnerExitCheck)',
    "    if (event?.reason !== 'quit') {",
    '      roster.active.clear()',
    '      nativeChatRosterChanged()',
    '    }',
    '    delete home.__orcaPiSubagents',
    '  })',
    '}',
    'function subscribe(piEventBus, lifecycleState: SubagentRoster): void {',
    '  const busRoster = piEventBus.__orcaPiSubagents',
    '  const subagentDetails = (lifecycleState.details ??= new Map<string, SubagentDetail>())',
    '  const registration = {}',
    '  const ownsPaneRoster = true',
    ...rosterSubscriptionLines(),
    ...getPiSubagentRosterEventSourceLines(false),
    '}'
  ].join('\n')
}
