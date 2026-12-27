import { TextDecoder } from 'node:util'
import { z } from 'zod'
import { RuntimeClientError } from '../runtime/connection/types'
import { AgentRequestMarkerSchema } from './agent-request-inventory'
import { RespondParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { RespondToQuestionParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'

const AnswerFile = z
  .object({
    workspaceId: z.string().min(1),
    sessionId: z.string().min(1),
    expectedRuntimeId: z.string().min(1),
    expectedRequests: AgentRequestMarkerSchema,
    itemId: z.string().min(1),
    kind: z.enum(['approval', 'question']),
    expectedRuntimeFence: z.number().int().positive(),
    expectedRevision: z.number().int().positive(),
    clientOperationId: z.string().refine((id) => parseAgentSessionOperationTimestamp(id) !== null),
    turnItemId: z.string().min(1).optional(),
    optionId: z.string().optional(),
    answers: z.unknown().optional()
  })
  .strict()
export type AgentRequestAnswerFile = z.infer<typeof AnswerFile>

/** Loads size-checked JSON using strict UTF-8, allowing one leading BOM and rejecting invalid bytes. */
export async function readAgentRequestAnswerFile(path: string): Promise<AgentRequestAnswerFile> {
  try {
    const { buffer: bytes } = await readNodeFileWithinLimit(path, 128 * 1024, {
      regularFileOnly: true
    })
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return parseAgentRequestAnswerFile(JSON.parse(content.replace(/^\uFEFF/, '')))
  } catch {
    throw new RuntimeClientError(
      'invalid_argument',
      'The request file is not a valid bounded native answer JSON file.'
    )
  }
}

/** Validates identity fields, matching session IDs and the native answer schema before submission. */
export function parseAgentRequestAnswerFile(value: unknown): AgentRequestAnswerFile {
  const parsed = AnswerFile.safeParse(value)
  if (!parsed.success || parsed.data.expectedRequests.sessionId !== parsed.data.sessionId) {
    throw new RuntimeClientError(
      'invalid_argument',
      'The request file has an invalid native request identity.'
    )
  }
  // The existing host schema preserves question ids, selected ids and UTF-8 typed answers verbatim.
  nativeAnswerParams(parsed.data)
  return parsed.data
}

/** Fingerprints native answer fields while preserving question IDs, choices and typed text. */
export function nativeAnswerParams(input: AgentRequestAnswerFile) {
  const envelope = {
    sessionId: input.sessionId,
    clientOperationId: input.clientOperationId,
    expectedRuntimeFence: input.expectedRuntimeFence,
    payloadFingerprint: '0'.repeat(64)
  }
  const fields = {
    itemId: input.itemId,
    expectedRevision: input.expectedRevision,
    ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
    ...(input.answers === undefined ? {} : { answers: input.answers })
  }
  const parsed =
    input.kind === 'approval'
      ? RespondParams.safeParse({ envelope, ...fields })
      : RespondToQuestionParams.safeParse({ envelope, ...fields })
  if (
    !parsed.success ||
    ('answers' in parsed.data && parsed.data.answers?.some((answer) => answer.attachments))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'The answer does not match the native approval/question schema.'
    )
  }
  const { envelope: _envelope, ...answerFields } = parsed.data
  return {
    ...answerFields,
    envelope: {
      ...envelope,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: `agentSession.respondTo:${input.kind}`,
        sessionId: input.sessionId,
        fields: answerFields
      })
    }
  }
}
