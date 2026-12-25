import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { acpErrorDataWords } from '../transport/acp-errors'
import type { AcpDialect } from './acp-dialect'

// A deleted conversation, a forgotten binding, and an id it never had each read differently (2026.12.21-beta.2).
const SESSION_GONE =
  /^(?:Session \S+ not found|(?:No session found|Session key not found): .+|Session ".+" was not found\.)$/

const keyedTitle = lazyZodSchema(() =>
  z.looseObject({ title: z.string(), _meta: z.looseObject({ sessionKey: z.string() }) })
)

export const OPENCLAW_ACP_DIALECT: AcpDialect = {
  // Until a conversation has a title, the Gateway reports its session key as one.
  placeholderTitle: (update) => {
    const report = keyedTitle.safeParse(update).data
    return report !== undefined && report.title === report._meta.sessionKey
  },
  // The Gateway still has the conversation unless it says otherwise, so never start over on an empty one.
  reopenRefusedKeepSession: (error) => !SESSION_GONE.test(acpErrorDataWords(error.data) ?? '')
}
