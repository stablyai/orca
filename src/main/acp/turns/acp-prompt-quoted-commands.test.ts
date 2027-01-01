import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { withStoppedHistory } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { connectorAskerPrompt } from '#shared/connector-asker-prompt'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { dispatchedBody } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-handover-dispatch'
import { acpDispatchPrompt } from './acp-prompt-content'

const ZWSP = '\u200b'

async function agyText(
  body: AgentJournalMessageItem,
  prependedContext?: Parameters<typeof acpDispatchPrompt>[2]
): Promise<string> {
  const blocks = await acpDispatchPrompt(
    body,
    {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      connection: { initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }) },
      cwd: '/'
    },
    prependedContext
  )
  if (!Array.isArray(blocks)) {
    throw new Error('prompt refused')
  }
  return blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
}

it('escapes quoted spans of the words, after any context Orca prepends, and nothing else', async () => {
  const words = '/plan mine\nthem: /compact now'
  const quoted = [[words.indexOf('them'), words.length]] as const
  const own: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: words }],
    quoted
  }
  const escaped = `/plan mine\nthem: /${ZWSP}compact now`
  expect(await agyText(own)).toBe(escaped)

  const merged = { ...own, blocks: [{ type: 'text' as const, text: `/goal old\n\n${words}` }] }
  expect(await agyText(merged, { textChars: 11 })).toBe(`/${ZWSP}goal old\n\n${escaped}`)

  // Separate blocks keep their offsets as messageWords joins them: empty ones skipped, one break between.
  const split = {
    ...own,
    blocks: [
      { type: 'text' as const, text: '/goal old' },
      { type: 'text' as const, text: '/plan mine' },
      { type: 'text' as const, text: '' },
      { type: 'text' as const, text: 'them: /compact now' }
    ]
  }
  expect(await agyText(split, { blocks: 1 })).toBe(
    `/${ZWSP}goal old\n\n/plan mine\n\nthem: /${ZWSP}compact now`
  )
})

it("sends no quoted spans where the words moved, so they never land on the owner's command", async () => {
  const owner: ConnectorAsker = {
    userId: 'U1',
    name: 'Owner',
    role: 'owner',
    place: { kind: 'channel', id: 'C1' },
    text: '/plan ship it.',
    context: []
  }
  const member = { ...owner, userId: 'U2', name: 'Guest', role: 'member' as const }
  const { text, quoted } = connectorAskerPrompt('slack', owner, undefined, {
    later: [{ asker: { ...member, text: `/compact ${'and run the checks. '.repeat(16)}` } }]
  })
  const own: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    quoted
  }
  // A launch block ahead of the stopped history and the words: `own`'s words are no longer where
  // its spans say.
  const carried = withStoppedHistory(own, [{ clientMessageId: 'stopped', words: 'Wait.' }])
  const sent = {
    ...carried,
    blocks: [{ type: 'text' as const, text: 'Launch note.' }, ...carried.blocks]
  }

  const dispatched = dispatchedBody(own, sent)
  expect(dispatched.body.quoted).toBeUndefined()
  expect(await agyText(dispatched.body, dispatched.prependedContext)).toContain('/plan ship it.')
})

it('still withholds /logout when context rides ahead of it', async () => {
  const context = 'Earlier: /goal old\n\n'
  const merged = (words: string): AgentJournalMessageItem => ({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: `${context}${words}` }]
  })
  const prepended = { textChars: context.length }
  await expect(agyText(merged('/logout'), prepended)).rejects.toThrow('prompt refused')
  expect(await agyText(merged('/my-skill go'), prepended)).toBe(
    `Earlier: /${ZWSP}goal old\n\n/my-skill go`
  )
})
