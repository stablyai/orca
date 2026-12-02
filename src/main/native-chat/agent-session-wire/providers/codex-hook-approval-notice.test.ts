import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { selectAgentSessionCurrentRequests } from '../../../../shared/agent-session/requests/agent-session-current-requests'
import {
  projectStructuredItemToNativeChat,
  projectStructuredItemsToNativeChat
} from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { chatApprovalFromJournal } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { unhandledProviderFrameJournalItem } from './unhandled-provider-frame'

const reason = 'plugin contents changed; hook approval required'
const summary = 'Codex SessionStart hook failed: plugin contents changed; hook approval required'

function row(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, body, revision: 1, sequence: 1, observedAt: 1 }
}

function hook(eventName: string, errors = [reason], inlineHeadBytes = 16384) {
  return unhandledProviderFrameJournalItem(
    'codex',
    'notification:hook/completed',
    {
      run: { eventName, status: 'failed', entries: errors.map((text) => ({ kind: 'error', text })) }
    },
    { inlineHeadBytes }
  )!.body
}

it.each(['sessionStart', 'userPromptSubmit', 'preToolUse'])(
  'retains the %s event in the journal but omits its live and replayed row',
  (name) => {
    for (const limit of [16384, 8]) {
      const event = row(name, hook(name, [reason], limit))
      const saved = JSON.stringify(event)
      expect(projectStructuredItemToNativeChat(event)).toBeNull()
      expect(projectStructuredItemsToNativeChat([JSON.parse(saved)])).toEqual([])
      expect(JSON.stringify(event)).toBe(saved)
    }
  }
)

it('keeps other failures, warnings and quoted messages visible', () => {
  expect(
    projectStructuredItemToNativeChat(row('repeated cause', hook('preToolUse', [reason, reason])))
  ).toBeNull()
  const other = hook('sessionStart', ['executable missing'])
  const items = [
    row('other failure', other),
    row('different error with same summary', { ...other, text: summary }),
    row('mixed', hook('preToolUse', [reason, 'executable missing'])),
    row('extra text', hook('preToolUse', [`${reason}.`], 8)),
    row('other event', hook('postToolUse')),
    row(
      'warning',
      unhandledProviderFrameJournalItem('codex', 'notification:warning', { message: summary })!.body
    ),
    row('other provider', {
      ...other,
      text: summary,
      providerFrame: { ...other.providerFrame!, provider: 'claude' }
    }),
    row('person quoting warning', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: summary }]
    })
  ]
  expect(projectStructuredItemsToNativeChat(items).map((item) => item.id)).toEqual(
    items.map((item) => item.itemId)
  )
})

it('keeps the separate pending approval and both choices after hiding a hook notice', () => {
  const item = row('approval', {
    kind: 'approval',
    title: 'Allow this command?',
    detail: null,
    options: [
      { id: 'allow', label: 'Allow' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedAt: null, resolvedBy: null }
  })
  const items = [row('warning', hook('sessionStart')), item]
  expect(projectStructuredItemsToNativeChat(items)).toEqual([])
  const prompts = selectAgentSessionCurrentRequests({ items })
  expect(prompts.map((prompt) => prompt.itemId)).toEqual(['approval'])
  const body = prompts[0]?.body
  expect(body?.kind === 'approval' && chatApprovalFromJournal(body)).toMatchObject({
    title: 'Allow this command?',
    options: [
      { label: 'Allow', send: 'allow' },
      { label: 'Deny', send: 'deny' }
    ]
  })
})
