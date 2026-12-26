// The seam both close paths converge on: retireNativeChatTab's last-view block owns the
// session-level teardown. The last view's close releases the session's a2ui state; a tab still
// showing the conversation keeps it (the conversation-aware showing gate, not the tab's).
import { describe, expect, it } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { getA2uiProcessor } from '@/components/native-chat/media/a2ui/native-chat-a2ui-processor-registry'
import { retireNativeChatTab } from './native-chat-removed-tab-retirement'

const BASIC_CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const SESSION = 'retire-a2ui-session'

const CREATE = {
  version: '1.0',
  createSurface: {
    surfaceId: 'order_summary',
    catalogId: BASIC_CATALOG,
    components: [{ id: 'root', component: 'Text', text: 'Confirm order' }],
    dataModel: {}
  }
}

function chatTab(overrides: Partial<Tab> = {}): Tab {
  return {
    id: 'tab-1',
    entityId: SESSION,
    groupId: 'group-1',
    worktreeId: 'wt-1',
    contentType: 'agent-session',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    agentSessionAgent: 'claude',
    ...overrides
  }
}

describe('retireNativeChatTab a2ui release', () => {
  it("the last view's close releases the session; a tab still showing keeps it", () => {
    const processor = getA2uiProcessor(SESSION)
    processor.processMessagesWithErrors([CREATE])
    expect(processor.getSurfaces().has('order_summary')).toBe(true)

    // A tab still showing the conversation keeps the session's processor.
    retireNativeChatTab(chatTab(), { 'wt-1': [chatTab({ id: 'tab-2' })] }, {})
    expect(getA2uiProcessor(SESSION)).toBe(processor)

    // The conversation's last view releases it: disposed, registry empty for the session.
    retireNativeChatTab(chatTab(), { 'wt-1': [] }, {})
    expect(getA2uiProcessor(SESSION)).not.toBe(processor)
    expect(processor.getSurfaces().size).toBe(0)
  })
})
