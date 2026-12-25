// `inbox.owner.counts`: how many entries wait for the owner, by source, for the Inbox badge while its panel is closed.
import type { OwnerInboxOpenCounts } from '../../../../../shared/owner-inbox/owner-inbox-open-counts'
import { countOpenOwnerInboxEntries } from '../../../orchestration/db/owner-inbox/owner-inbox-open-counts'
import { defineMethod, notShared } from '../../core'
import { ownerOnly } from '../bots-caller-gates'

export const OWNER_INBOX_OPEN_COUNT_METHODS = [
  defineMethod({
    name: 'inbox.owner.counts',
    ...notShared('workspace'),
    params: null,
    handler: (_params, context): OwnerInboxOpenCounts => {
      ownerOnly(context, 'Only your owner answers questions, in Orca.')
      // Like a list, a count opens no database for a host no agent ever wrote to.
      const db = context.runtime.getExistingOrchestrationDb()
      if (!db) {
        return { groups: [] }
      }
      return { groups: countOpenOwnerInboxEntries(db) }
    }
  })
]
