import * as z from 'zod'
import { translate } from '../../i18n/mobile-i18n'
import {
  textGenerationFailureCodeFields,
  type TextGenerationFailureFields
} from '../../../../src/shared/text-generation/text-generation-failure-copy'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

export type MobileGenerateCommitMessageResult =
  | { success: true; message: string }
  | ({ success: false; canceled?: boolean } & TextGenerationFailureFields)

// Preserve delivery-unknown on lost mutation replies; rejection does not prove the host did nothing.

// Accepted commits may fail in-band; absent/null payloads remain failed outcomes, while malformed success flags reject.
const gitCommitOutcomeSchema = z
  .object({
    success: z.boolean().optional(),
    error: z.unknown().optional(),
    // Absent from older hosts; a malformed code is dropped so the English still shows.
    errorCode: z.string().optional().catch(undefined)
  })

  .nullish()
  .transform((value) => ({
    success: value?.success,
    error: value?.error,
    errorCode: value?.errorCode
  }))

export const gitCommitRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.commit-staged',
    method: 'git.commit',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('commit-outcome', gitCommitOutcomeSchema)
  })
)

// Only acceptance is consumed; requiring unread payload fields would reject compatible hosts.
const unreadPayload = z.unknown()

export const gitPushRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.push-branch',
    method: 'git.push',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('push-accepted', unreadPayload)
  })
)

export const gitFastForwardRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.fast-forward-branch',
    method: 'git.fastForward',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('fast-forward-accepted', unreadPayload)
  })
)

export const gitBulkStageRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.bulk-stage',
    method: 'git.bulkStage',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('stage-accepted', unreadPayload)
  })
)

export const gitStageRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.stage-file',
    method: 'git.stage',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('stage-accepted', unreadPayload)
  })
)

export const gitUnstageRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.unstage-file',
    method: 'git.unstage',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('unstage-accepted', unreadPayload)
  })
)

export const gitBulkUnstageRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.bulk-unstage',
    method: 'git.bulkUnstage',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('unstage-accepted', unreadPayload)
  })
)

function generateFailedMessage(): string {
  return translate(
    'sourceControl.commitMessageAi.generateFailed',
    'Failed to generate commit message'
  )
}

// Normalize malformed generation replies to UI fallbacks; preserve cancellation even with an empty error.
function noMessageGeneratedMessage(): string {
  return translate('sourceControl.commitMessageAi.emptyMessage', 'No commit message generated')
}

const generatedCommitMessageSchema: z.ZodType<MobileGenerateCommitMessageResult, unknown> = z
  .union([
    z
      .object({ success: z.literal(true), message: z.string().min(1) })

      .transform((value): MobileGenerateCommitMessageResult => ({
        success: true,
        message: value.message
      })),
    z
      .object({
        success: z.literal(false),
        error: z
          .string()
          .min(1)
          .catch(() => noMessageGeneratedMessage()),
        errorCode: z.string().optional().catch(undefined),
        errorParams: z
          .record(z.string(), z.union([z.string(), z.number()]))
          .optional()
          .catch(undefined),
        errorDetail: z.string().optional().catch(undefined),
        canceled: z.unknown().optional()
      })

      .transform((value): MobileGenerateCommitMessageResult => ({
        success: false,
        error: value.error,
        ...(value.errorCode !== undefined ? { errorCode: value.errorCode } : {}),
        ...(value.errorParams !== undefined ? { errorParams: value.errorParams } : {}),
        ...(value.errorDetail !== undefined ? { errorDetail: value.errorDetail } : {}),
        ...(value.canceled ? { canceled: true } : {})
      })),
    // Null/non-object means generation failed; unreadable objects use the no-message fallback.
    z
      .unknown()
      .refine((value) => !value || typeof value !== 'object')
      .transform((): MobileGenerateCommitMessageResult => ({
        success: false,
        error: generateFailedMessage()
      }))
  ])
  .catch((): MobileGenerateCommitMessageResult => ({
    success: false,
    error: noMessageGeneratedMessage()
  }))

export const gitGenerateCommitMessageRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.generate-commit-message',
    method: 'git.generateCommitMessage',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('generated-commit-message', generatedCommitMessageSchema)
  })
)

export const gitCancelGenerateCommitMessageRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.cancel-generate-commit-message-or-skip',
    method: 'git.cancelGenerateCommitMessage',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cancel-accepted', unreadPayload)
  })
)

export type MobileGeneratedPullRequestFields = {
  base: string
  title: string
  body: string
  draft: boolean
}

export type MobileGeneratePullRequestFieldsResult =
  | { success: true; fields: MobileGeneratedPullRequestFields }
  | ({ success: false; canceled?: boolean } & TextGenerationFailureFields)

function noFieldsGeneratedMessage(): string {
  return translate(
    'sourceControl.prCreate.emptyDescription',
    'No pull request description generated'
  )
}

const generatedPullRequestFieldsSchema: z.ZodType<MobileGeneratePullRequestFieldsResult, unknown> =
  z
    .union([
      z
        .object({
          success: z.literal(true),
          fields: z.object({
            base: z.string(),
            title: z.string(),
            body: z.string(),
            draft: z.boolean()
          })
        })
        .transform((value): MobileGeneratePullRequestFieldsResult => ({
          success: true,
          fields: value.fields
        })),
      z
        .object({
          success: z.literal(false),
          error: z
            .string()
            .min(1)
            .catch(() => noFieldsGeneratedMessage()),
          canceled: z.unknown().optional(),
          // Older hosts omit these; a malformed value keeps the English error instead of failing the read.
          errorCode: z.string().optional().catch(undefined),
          errorParams: z
            .record(z.string(), z.union([z.string(), z.number()]))
            .optional()
            .catch(undefined),
          errorDetail: z.string().optional().catch(undefined)
        })
        .transform((value): MobileGeneratePullRequestFieldsResult => ({
          success: false,
          error: value.error,
          ...textGenerationFailureCodeFields(value),
          ...(value.canceled ? { canceled: true } : {})
        }))
    ])
    .catch((): MobileGeneratePullRequestFieldsResult => ({
      success: false,
      error: noFieldsGeneratedMessage()
    }))

export const gitGeneratePullRequestFieldsRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.generate-pull-request-fields',
    method: 'git.generatePullRequestFields',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('generated-pull-request-fields', generatedPullRequestFieldsSchema)
  })
)

export const gitCancelGeneratePullRequestFieldsRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.cancel-generate-pull-request-fields-or-skip',
    method: 'git.cancelGeneratePullRequestFields',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cancel-accepted', unreadPayload)
  })
)
