import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import { acpPermissionPresentationFromRequest } from '../requests/acp-timeline-requests'
import type { AcpRequestPresentation } from './acp-dialect'

const PRESENTATION_MAX_CHARS = 512

export function approvalRequestPresentation(
  method: string,
  params: unknown,
  extract: (request: RequestPermissionRequest) => string | undefined
): AcpRequestPresentation | undefined {
  if (method !== 'session/request_permission') {
    return undefined
  }
  const request = readAcpPermissionRequest(params, () => {})
  if (!request) {
    return undefined
  }
  const description = extract(request)?.trim()
  return description
    ? acpPermissionPresentationFromRequest(
        request,
        sliceAtCodeUnitLimit(description, PRESENTATION_MAX_CHARS)
      )
    : undefined
}

// A /g pattern is safe here: lastIndex is reset per block, so results never depend on call order.
/** The first non-blank capture, untrimmed, for text such as a command that must be shown exactly. */
export function approvalTextFromToolCall(
  pattern: RegExp,
  request: RequestPermissionRequest
): string | undefined {
  return request.toolCall.content
    ?.map((block) => {
      if (block.type !== 'content' || block.content.type !== 'text') {
        return undefined
      }
      pattern.lastIndex = 0
      return pattern.exec(block.content.text)?.[1]
    })
    .find((text) => text?.trim())
}

export function approvalNameFromToolCall(
  pattern: RegExp,
  request: RequestPermissionRequest
): string | undefined {
  return approvalTextFromToolCall(pattern, request)?.trim()
}
