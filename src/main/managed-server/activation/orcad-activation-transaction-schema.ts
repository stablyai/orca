import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { OrcadManagedStopRequestSchema } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  ORCAD_INSTALL_MODEL,
  remoteInstallDirName,
  remoteInstallVersionDirRegex
} from '../install/remote-install-model'

export const ORCAD_ACTIVATION_TRANSACTION_SCHEMA_VERSION = 1

const RemoteVersionSchema = lazyZodSchema(() =>
  z
    .string()
    .refine(
      (version) =>
        remoteInstallVersionDirRegex(ORCAD_INSTALL_MODEL).test(
          remoteInstallDirName(ORCAD_INSTALL_MODEL, version)
        ),
      'Expected a safe remote install version'
    )
)
const SafeSnapshotNameSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9][A-Za-z0-9.+-]*$/u)
)
const SnapshotVerdictSchema = lazyZodSchema(() =>
  z.object({
    dirName: SafeSnapshotNameSchema,
    state: z.enum(['pending', 'captured', 'empty'])
  })
)
const createOrcadActivationTransactionCommonFields = () => ({
  schemaVersion: z.literal(ORCAD_ACTIVATION_TRANSACTION_SCHEMA_VERSION),
  transactionId: z.uuid(),
  startedAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  recordBefore: z.unknown()
})

// Unknown operations must keep older clients from releasing recovery fences.
export const OrcadActivationTransactionSchema = lazyZodSchema(() => {
  const commonFields = createOrcadActivationTransactionCommonFields()
  return z
    .discriminatedUnion('operation', [
      z.object({
        ...commonFields,
        operation: z.literal('activate'),
        phase: z.enum([
          'prepared',
          'stop-requested',
          'incumbent-stopped',
          'snapshot-captured',
          'candidate-ready'
        ]),
        candidateVersion: RemoteVersionSchema,
        /** Absent in older journals; null when the activating app reported no version. */
        candidateAppVersion: z.string().min(1).nullable().optional(),
        recordAfter: z.unknown().nullable(),
        snapshot: SnapshotVerdictSchema,
        stopRequest: OrcadManagedStopRequestSchema.optional(),
        candidateProcess: z
          .object({
            pid: z.number().int().positive(),
            startedAtMs: z.number().nullable(),
            linuxStartTicks: z.string().optional(),
            bootId: z.string().optional()
          })
          .optional()
      }),
      z.object({
        ...commonFields,
        operation: z.literal('rollback'),
        phase: z.enum([
          'prepared',
          'incumbent-stopped',
          'rescue-captured',
          'rollback-state-restored',
          'target-ready'
        ]),
        incumbentVersion: RemoteVersionSchema,
        targetVersion: RemoteVersionSchema,
        recordAfter: z.unknown(),
        rescue: SnapshotVerdictSchema,
        stopRequest: OrcadManagedStopRequestSchema.optional()
      }),
      z.object({
        ...commonFields,
        operation: z.literal('decommission'),
        phase: z.enum(['prepared', 'stop-dispatched', 'process-exited']),
        activeVersion: RemoteVersionSchema,
        recordAfter: z.unknown(),
        /** Persist instance-bound stop intent before sending it to the host. */
        request: OrcadManagedStopRequestSchema.nullable(),
        dispatched: z
          .object({
            phase: z.enum(['stop-dispatched', 'process-exited']),
            request: OrcadManagedStopRequestSchema
          })
          .optional()
      })
    ])
    .superRefine((transaction, context) => {
      if (transaction.operation === 'decommission') {
        if ((transaction.phase === 'prepared') !== (transaction.request === null)) {
          context.addIssue({
            code: 'custom',
            message: 'Stop request is inconsistent with phase'
          })
        }
        if (transaction.dispatched && transaction.phase !== 'prepared') {
          context.addIssue({ code: 'custom', message: 'Dispatched stop is filed twice' })
        }
        const request = transaction.dispatched?.request ?? transaction.request
        if (request && request.transactionId !== transaction.transactionId) {
          context.addIssue({
            code: 'custom',
            message: 'Stop request names another transaction'
          })
        }
        return
      }
      const stopPhase = transaction.operation === 'activate' ? 'stop-requested' : 'prepared'
      if (
        (transaction.phase === 'stop-requested' && !transaction.stopRequest) ||
        (transaction.stopRequest &&
          (transaction.phase !== stopPhase ||
            transaction.stopRequest.schemaVersion !== 2 ||
            transaction.stopRequest.transactionId !== transaction.transactionId ||
            (transaction.operation === 'rollback' &&
              transaction.stopRequest.version !== transaction.incumbentVersion)))
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Stop request does not match the prepared transaction'
        })
      }
      const beforeVerdict =
        transaction.phase === 'prepared' ||
        transaction.phase === 'stop-requested' ||
        transaction.phase === 'incumbent-stopped'
      const verdict =
        transaction.operation === 'activate' ? transaction.snapshot : transaction.rescue
      if (beforeVerdict && verdict.state !== 'pending') {
        context.addIssue({
          code: 'custom',
          message: 'Snapshot state advanced before its phase'
        })
      }
      if (!beforeVerdict && verdict.state === 'pending') {
        context.addIssue({
          code: 'custom',
          message: 'Snapshot phase has no durable verdict'
        })
      }
      if (
        transaction.operation === 'activate' &&
        (transaction.phase === 'candidate-ready') !== (transaction.recordAfter !== null)
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Committed record is inconsistent with phase'
        })
      }
    })
})
