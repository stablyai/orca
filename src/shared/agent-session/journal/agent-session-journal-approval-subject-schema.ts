import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { openDiscriminatedUnion } from './agent-session-journal-open-union'

/** Open like blocks; a subject this build cannot draw is never approvable here
 *  (agent-session-approval-subject.ts). */
export const AgentJournalApprovalSubjectSchema = lazyZodSchema(() =>
  openDiscriminatedUnion(
    z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('plan'),
        text: z.string().min(1),
        filePath: z.string().optional()
      }),
      z.object({
        kind: z.literal('url'),
        url: z.string().min(1),
        completedAt: z.number().finite().optional()
      })
    ])
  )
)

export const AgentJournalApprovalMatchedAskRuleSchema = lazyZodSchema(() =>
  z.object({
    source: z.string(),
    toolName: z.string(),
    ruleContent: z.string().optional()
  })
)
