import { join } from 'node:path'
import {
  getPiSubagentRosterEventSourceLines,
  getPiSubagentSnapshotSourceLines,
  rosterSubscriptionLines
} from '../../managed-extensions/agent-status/agent-status-subagent-roster-source'
import { piTitlebarExtensionService } from '../../managed-extensions/titlebar-extension-service'
import { writePiExtensionFile } from './pi-extension-file'

export type PiExtensionPolicy = { managed: boolean; rosterFallback: boolean }

// Keep launches without a fallback synchronous, including managed refreshes.
export function preparePiChatRoster(
  policy: PiExtensionPolicy | undefined,
  accountDirectory: string,
  dataDirectory: string
): Promise<string> | undefined {
  const managed = policy?.managed
    ? piTitlebarExtensionService.installManagedExtensions(accountDirectory, 'pi')
    : undefined
  if (!policy?.rosterFallback || managed?.statusExtensionPath) {
    return undefined
  }
  return writePiExtensionFile(
    join(dataDirectory, 'pi-native-chat'),
    'orca-subagents.ts',
    getPiChatRosterExtensionSource()
  )
}

// A managed extension loaded later adopts this roster and replaces its event callbacks.
function getPiChatRosterExtensionSource(): string {
  return [
    'function isOmpRuntime(): boolean { return false }',
    ...getPiSubagentSnapshotSourceLines(),
    'export default function (pi): void {',
    '  if (!process.env.ORCA_STRUCTURED_SESSION) return',
    '  const piEventBus = pi.events',
    '  const home = globalThis as { __orcaPiSubagents?: SubagentRoster; __orcaPiReloadRoster?: SubagentRoster }',
    '  const busRoster = piEventBus?.__orcaPiSubagents',
    '  if (!piEventBus?.on || piEventBus.__orcaPiSubagentsHeard || busRoster || home.__orcaPiSubagents) return',
    '  const lifecycleState: SubagentRoster = home.__orcaPiReloadRoster ?? { active: new Set<string>(), waiting: false }',
    '  delete home.__orcaPiReloadRoster',
    '  subagentRoster = home.__orcaPiSubagents = lifecycleState',
    '  const subagentDetails = (lifecycleState.details ??= new Map<string, SubagentDetail>())',
    '  const registration = {}',
    '  const ownsPaneRoster = true',
    ...rosterSubscriptionLines(),
    ...getPiSubagentRosterEventSourceLines(false),
    '  const owner = lifecycleState.onEvent',
    "  pi.on('session_start', (_event, ctx) => {",
    '    if (owner !== lifecycleState.onEvent) return',
    '    captureNativeChatUi(ctx)',
    '    if (lifecycleState.active.size) nativeChatRosterChanged()',
    '  })',
    "  pi.on('session_shutdown', (event) => {",
    '    if (owner !== lifecycleState.onEvent) return',
    "    if (event?.reason === 'reload') home.__orcaPiReloadRoster = lifecycleState",
    "    else if (event?.reason !== 'quit') {",
    '      lifecycleState.active.clear()',
    '      nativeChatRosterChanged()',
    '    }',
    '    delete home.__orcaPiSubagents',
    '    lifecycleState.onEvent = lifecycleState.onRunnerExit = undefined',
    '  })',
    '}'
  ].join('\n')
}
