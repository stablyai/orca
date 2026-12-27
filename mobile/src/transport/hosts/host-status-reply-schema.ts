import * as z from 'zod'
import { salvagedOptional } from '../../../../src/shared/validation/zod-salvage'
import { NODE_PLATFORM_NAMES } from '../connection/mobile-runtime-host-platform'
import { HOST_MACHINE_KINDS } from '../../../../src/shared/execution-host/host-machine-line'

// An unknown future kind drops the whole field, so the row shows the OS alone; a bad model only loses the model.
export const HostMachineSchema = z.object({
  kind: z.enum(HOST_MACHINE_KINDS),
  model: z.string().trim().min(1).max(128).nullable().catch(null)
})

// Keep fields optional across host versions; older admitted hosts may report none.
// Salvage capabilities as a whole: dropping only bad entries would publish a set the legacy probe rejected.
// Require an object; each transport reader decides what unreadable status means to its own fallback policy.
export const hostStatusSchema = z.looseObject({
  protocolVersion: salvagedOptional('protocolVersion', z.number()),
  minCompatibleMobileVersion: salvagedOptional('minCompatibleMobileVersion', z.number()),
  appVersion: salvagedOptional('appVersion', z.string()),
  runtimeId: salvagedOptional('runtimeId', z.string()),
  floatingWorkspaceEnabled: salvagedOptional('floatingWorkspaceEnabled', z.boolean()),
  capabilities: salvagedOptional('capabilities', z.array(z.string())),
  hostPlatform: salvagedOptional('hostPlatform', z.enum(NODE_PLATFORM_NAMES)),
  terminalWindowsShell: salvagedOptional('terminalWindowsShell', z.string().nullable()),
  machineName: salvagedOptional('machineName', z.string()),
  hostMachine: salvagedOptional('hostMachine', HostMachineSchema),
  // This phone's own pairing is a desktop link, so the host leaves every chat out of its tabs.
  agentSessionsHidden: salvagedOptional('agentSessionsHidden', z.boolean()),
  // Strings, not enums: a future install mode or reason still shows the generic update steps.
  remoteUpdateSupport: salvagedOptional(
    'remoteUpdateSupport',
    z.looseObject({ installMode: z.string(), automatic: z.boolean(), reason: z.string() })
  ),
  hostDescriptor: salvagedOptional(
    'hostDescriptor',
    z.looseObject({ installationId: salvagedOptional('installationId', z.string()) })
  )
})

export type HostStatusReply = z.output<typeof hostStatusSchema>
