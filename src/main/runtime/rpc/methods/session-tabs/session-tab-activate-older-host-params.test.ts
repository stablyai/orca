// An older host's session.tabs.activate params, as every shipped version declared them: a non-strict
// z.object chain parsed by the dispatcher's compiled safeParse. The client sends `resumeHint` without
// a capability gate on the strength of this.
import { describe, expect, it } from 'vitest'
import { getCompiledSchema } from '../../../../schema-validation/zod-schema-compilation'
import { ActivateTab } from '../../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { BotLinkOpenTargetSchema } from '../../../../../shared/bots/links/bot-link-open-target'
import { SessionTabListPerson } from '../../../../../shared/rpc-contract/session-tabs/session-tab-list-person-params'

// Why rebuilt here: BotLinkActivateTab as shipped before the hint field existed.
const OlderHostActivateTab = ActivateTab.extend({
  botLinkTarget: BotLinkOpenTargetSchema.optional(),
  person: SessionTabListPerson.optional()
})

describe('an older host receiving a resume hint', () => {
  it('strips the unknown field and opens the tab as before', () => {
    const result = getCompiledSchema(OlderHostActivateTab).safeParse({
      worktree: 'id:wt',
      tabId: 'host-tab-1',
      intent: 'user',
      resumeHint: { agent: 'claude', providerSession: { key: 'session_id', id: 'saved' } }
    })
    expect(result.success).toBe(true)
    expect(result.data).toEqual({ worktree: 'id:wt', tabId: 'host-tab-1', intent: 'user' })
  })
})
