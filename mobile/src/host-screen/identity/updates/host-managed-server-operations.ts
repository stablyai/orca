// The two desktop RPCs a phone uses for the computer's SSH-managed servers; the desktop answers both.
import * as z from 'zod'
import type { OrcadManagedPastLiveTerminals } from '../../../../../src/shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

/** What the phone shows of a managed server: the Orca it runs, and the build Update would move it to. */
export type ManagedServerUpdateStatus = {
  activeVersion: string | null
  /** The Orca release behind `activeVersion`, when the desktop knows it. */
  activeAppVersion: string | null
  /** The desktop's bundled build when Update would move the server to it. */
  availableUpdate: string | null
  /** A recovery or migration holds updates; the desktop shows why. */
  held: boolean
}

const StatusSchema = z
  .looseObject({
    activeVersion: z.string().nullable().catch(null),
    activeAppVersion: z.string().nullable().optional().catch(undefined),
    availableUpdate: z.string().nullable().optional().catch(undefined),
    recovery: z.unknown().optional(),
    migration: z.unknown().optional()
  })
  .transform((status): ManagedServerUpdateStatus => ({
    activeVersion: status.activeVersion,
    activeAppVersion: status.activeAppVersion ?? null,
    availableUpdate: status.availableUpdate ?? null,
    held: Boolean(status.recovery) || Boolean(status.migration)
  }))

/** An update's outcome, as much of it as the phone acts on. */
export type ManagedServerUpdateOutcome =
  | { outcome: 'created' | 'updated' | 'already-current'; activeVersion: string }
  | { outcome: 'deferred'; code: string; reason: string; forceable?: boolean }

const OutcomeSchema = z.union([
  z.looseObject({
    outcome: z.enum(['created', 'updated', 'already-current']),
    activeVersion: z.string()
  }),
  z.looseObject({
    outcome: z.literal('deferred'),
    code: z.string(),
    reason: z.string(),
    forceable: z.boolean().optional().catch(undefined)
  })
]) satisfies z.ZodType<ManagedServerUpdateOutcome>

export const managedServerStatusRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'managedServer.status',
    method: 'managedServer.status',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('managed-server-status', StatusSchema)
  })
)

export const managedServerUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'managedServer.update',
    method: 'managedServer.update',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('managed-server-update', OutcomeSchema)
  })
)

export type ManagedServerUpdateParams = {
  selector: string
  pastLiveTerminals?: OrcadManagedPastLiveTerminals
}
