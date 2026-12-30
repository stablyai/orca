import {
  RELAY_ADMISSION_BUDGETS,
  cellPlacementCeiling,
  relayCellAdmissionBounds
} from '@orca-cloud/relay-contract/admission-budgets'
import { RELAY_DEFAULT_REGION } from '@orca-cloud/relay-contract/relay-regions'
import type { Hono } from 'hono'
import { z } from 'zod'
import { supportedCellFlags } from '../cell/control-flags/cell-flags.js'
import type { RelayConfig } from '../config.js'
import { requestTooLarge } from './admin-operation-rejection.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

const RuntimeStatusSchema = z.object({ v: z.literal(1) }).strict()

export function registerRuntimeStatusRoute(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<
    RelayAppOperations,
    | 'cellFlags'
    | 'reservePlacement'
    | 'cellAdmitModeEffective'
    | 'cellPhonePathEffective'
    | 'isDraining'
    | 'runtimeCounts'
  >
): void {
  app.post('/v1/admin/runtime-status', async (context) => {
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = RuntimeStatusSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    return context.json({
      v: 1,
      role: config.role,
      cellId: config.cellId,
      cellUrl: config.cellUrl,
      region: config.region ?? RELAY_DEFAULT_REGION,
      imageDigest: config.imageDigest ?? null,
      draining: operations.isDraining?.() ?? false,
      regionalRehomeProtocol: config.rehomeAudience && config.rehomeDirectorServiceAccount ? 3 : 0,
      // The flag workflow's read-back: applied switches, never the desired object.
      ...(operations.cellFlags
        ? {
            flagsApplied: operations.cellFlags(),
            supportedFlags: supportedCellFlags(),
            // The flag tool paces a flip back's wait from it.
            databasePoolMax: config.databasePoolMax
          }
        : {}),
      ...(operations.cellAdmitModeEffective
        ? { admitModeEffective: operations.cellAdmitModeEffective() }
        : {}),
      ...(operations.cellPhonePathEffective
        ? { phonePathEffective: operations.cellPhonePathEffective() }
        : {}),
      // Placement as built, not as configured: `on` only when this director books reserve cells.
      ...(config.role === 'director'
        ? { reservePlacement: operations.reservePlacement?.placementMode ?? 'off' }
        : {}),
      connectionCapacity:
        config.connectionHardCap === undefined
          ? null
          : {
              hardCap: config.connectionHardCap,
              controlRebindReserve: RELAY_ADMISSION_BUDGETS.reservedHostControls,
              ordinaryConnectionLimit: relayCellAdmissionBounds(config.connectionHardCap)
                .socketAdmissionCeiling,
              unobservedBound: config.connectionUnobservedBound!,
              normalAdmissionPause: cellPlacementCeiling(
                config.connectionHardCap,
                config.connectionUnobservedBound!
              )
            },
      runtime: operations.runtimeCounts?.() ?? null
    })
  })
}
