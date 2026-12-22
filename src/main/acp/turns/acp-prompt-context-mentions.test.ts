import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { dispatchedBody } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-handover-dispatch'
import { acpDispatchPrompt } from './acp-prompt-content'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function files(): Promise<{ dir: string; recap: string; own: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-acp-mentions-'))
  dirs.push(dir)
  const recap = join(dir, 'recap.txt')
  const own = join(dir, 'own.txt')
  await Promise.all([writeFile(recap, 'recap'), writeFile(own, 'own')])
  return { dir, recap, own }
}

const user = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

async function linkedFiles(
  own: AgentJournalMessageItem,
  sent: AgentJournalMessageItem,
  cwd: string
): Promise<string[]> {
  const dispatched = dispatchedBody(own, sent)
  const blocks = await acpDispatchPrompt(
    dispatched.body,
    {
      spec: DSH_LAUNCH_SPEC,
      connection: { initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }) },
      cwd
    },
    dispatched.prependedContext
  )
  if (!Array.isArray(blocks)) {
    throw new Error('prompt refused')
  }
  return blocks.flatMap((block) =>
    block.type === 'resource_link' ? [block.name ?? block.uri] : []
  )
}

it('links @file mentions in the person words only, not in prepended context blocks', async () => {
  const { dir, recap, own } = await files()
  const recapBlock = { type: 'text' as const, text: `[user] @"${recap}" why?` }
  const ownMention = user(`hello @"${own}"`)
  const ownPlain = user('hello')
  expect(
    await linkedFiles(
      ownMention,
      { ...ownMention, blocks: [recapBlock, ...ownMention.blocks] },
      dir
    )
  ).toEqual([own])
  expect(
    await linkedFiles(ownPlain, { ...ownPlain, blocks: [recapBlock, ...ownPlain.blocks] }, dir)
  ).toEqual([])
})

it('trims prepended context merged ahead of the person words before linking mentions', async () => {
  const { dir, recap, own } = await files()
  const prefix = `[user] @"${recap}" why?\n\n`
  const text = `hello @"${own}"`
  expect(await linkedFiles(user(text), user(`${prefix}${text}`), dir)).toEqual([own])
})
