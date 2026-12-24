import { z } from 'zod'
import { ncaModelLabel } from '../../../shared/agent-launch/catalog/nca-model-label'
import { truncateToolDetail } from '../../../shared/native-chat/tools/native-chat-tool-summary'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { acpPermissionPresentation } from '../requests/acp-timeline-requests'
import type { AcpDialect, AcpRequestPresentation } from './acp-dialect'

const approvalEvidence = lazyZodSchema(() => {
  const text = z
    .object({ text: z.string(), truncated: z.boolean() })
    .transform((value) => value.text + (value.truncated ? ' […]' : ''))
  return z.object({
    toolCall: z.object({
      rawInput: z.object({
        facts: z.array(
          z.object({ label: z.string(), value: text, detail: z.boolean().optional() })
        ),
        authority: text,
        scopeDetail: text,
        reason: z.object({ text }).nullish()
      })
    })
  })
})

// NCA's title asks for permission; the action and scope live in the host's display evidence.
function approvalRequest(method: string, params: unknown): AcpRequestPresentation | undefined {
  if (method !== 'session/request_permission') {
    return undefined
  }
  const evidence = approvalEvidence.safeParse(params).data?.toolCall.rawInput
  if (!evidence) {
    return undefined
  }
  const facts = (detail: boolean) =>
    evidence.facts
      .filter((fact) => !!fact.detail === detail)
      .map((fact) => `${fact.label}: ${fact.value}`)
  const presentation = acpPermissionPresentation(
    params,
    truncateToolDetail(facts(false).join('\n'))
  )
  const { body } = presentation
  if (body.kind === 'approval') {
    body.detail = truncateToolDetail(
      [evidence.scopeDetail, evidence.authority, ...facts(true)].join('\n')
    )
    if (evidence.reason) {
      body.decisionReason = truncateToolDetail(evidence.reason.text)
    }
  }
  return presentation
}

export const NCA_ACP_DIALECT: AcpDialect = {
  clientCapabilities: { elicitation: { form: {} } },
  request: approvalRequest,
  modelLabel: ncaModelLabel,
  // Another NCA client can hold the writer. Never replace that conversation on a failed resume.
  reopenRefusedKeepSession: () => true
}
