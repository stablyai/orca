import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { HANDLER_GROUPS, type HandlerGroup } from './handler-group-manifest'
import { readOrcaCliVersion } from '../cli-version'
import {
  assertDeviceAllows,
  devicePolicyStatus
} from '../../shared/orca-profiles/managed-device-policy'

export type HandlerContext = {
  flags: Map<string, string | boolean>
  client: RuntimeClient
  cwd: string
  json: boolean
  rawArgs?: string[]
}

export type CommandHandler = (ctx: HandlerContext) => Promise<void>

// Load only the selected handler group to avoid importing unrelated command dependencies.
function buildRoutes(groups: readonly HandlerGroup[]): Map<string, HandlerGroup> {
  const table = new Map<string, HandlerGroup>()
  for (const group of groups) {
    for (const key of group.keys) {
      const owner = table.get(key)
      if (owner) {
        throw new Error(
          `Duplicate CLI handler registration for "${key}" (${owner.name} and ${group.name})`
        )
      }
      table.set(key, group)
    }
  }
  return table
}

const ROUTES = buildRoutes(HANDLER_GROUPS)

// These commands run before session adoption or selection of a local or paired host.
export const LOCAL_COMMANDS: Readonly<Record<string, (json: boolean) => void>> = {
  'policy status': (json) => {
    process.stdout.write(
      `${JSON.stringify(devicePolicyStatus(readOrcaCliVersion()), null, json ? 0 : 2)}\n`
    )
  }
}

export const HANDLER_COMMAND_KEYS: ReadonlySet<string> = new Set([
  ...ROUTES.keys(),
  ...Object.keys(LOCAL_COMMANDS)
])

// A paired host may be unmanaged. Apply this computer's veto before handing it work.
export function assertCliDeviceAccess(
  key: string,
  flags: ReadonlyMap<string, string | boolean>
): void {
  const group = ROUTES.get(key)?.name
  if (group?.startsWith('browser-')) {
    assertDeviceAllows('disableEmbeddedBrowser')
    if (key === 'cookie sources' || key === 'cookie import' || key === 'cookie refresh') {
      assertDeviceAllows('disableBrowserDataImport')
    }
  } else if (group === 'computer') {
    assertDeviceAllows('disableComputerUse')
  } else if (group === 'bot' || group?.startsWith('bot-') || group === 'slack') {
    assertDeviceAllows('disableBots')
  } else if (
    group?.startsWith('plugin-dev-') ||
    group === 'plugin-view' ||
    key === 'plugin dev load' ||
    key === 'plugin dev reload' ||
    key === 'plugin restart' ||
    key === 'plugin enable' ||
    key === 'plugin system on'
  ) {
    assertDeviceAllows('disablePlugins')
  } else if (key === 'auth login' || key === 'skills share' || group === 'artifacts') {
    assertDeviceAllows('disableOrcaCloud')
    if (key === 'artifacts share' || key === 'artifacts update') {
      assertDeviceAllows('disableArtifactSharing')
    }
  } else if (key === 'automations run') {
    assertDeviceAllows('disableUnattendedAgents')
  } else if (key === 'pair' || key === 'pair mobile') {
    assertDeviceAllows('disableRemoteControl')
    if (key === 'pair mobile' || flags.has('mobile')) {
      assertDeviceAllows('disableMobileAccess')
    }
    if (flags.has('relay')) {
      assertDeviceAllows('disableRelay')
    }
  }
}

export async function dispatch(commandPath: string[], ctx: HandlerContext): Promise<void> {
  const key = commandPath.join(' ')
  const group = ROUTES.get(key)
  if (!group) {
    throw new RuntimeClientError('invalid_argument', `Unknown command: ${key}`)
  }
  const handler = (await group.load())[key]
  // Missing handlers indicate drift from the CI-verified manifest.
  if (!handler) {
    throw new RuntimeClientError(
      'invalid_argument',
      `CLI handler group "${group.name}" does not export "${key}"`
    )
  }
  await handler(ctx)
}
