import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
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

it('links adjacent file mentions in order and keeps a real comma-delimited name intact', async () => {
  const { dir } = await files()
  await writeFile(join(dir, 'notes.txt'), 'decoy')
  await writeFile(join(dir, 'my @notes.txt here'), 'notes')
  const list = user('Compare @recap.txt,@own.txt、@"my @notes.txt here"')
  expect(await linkedFiles(list, list, dir)).toEqual(['recap.txt', 'own.txt', 'my @notes.txt here'])

  await writeFile(join(dir, 'recap.txt,@own.txt'), 'one file')
  await writeFile(join(dir, 'own.txt!'), 'punctuated')
  const mixed = user('@own.txt!,@notes.txt,@recap.txt,@own.txt,@recap.txt')
  expect(await linkedFiles(mixed, mixed, dir)).toEqual([
    'own.txt!',
    'notes.txt',
    'recap.txt,@own.txt',
    'recap.txt'
  ])
})

it('matches punctuation inside quoted file mentions literally', async () => {
  const { dir } = await files()
  const inside = user('@"own.txt!"')
  const outside = user('@"own.txt"!')
  expect(await linkedFiles(inside, inside, dir)).toEqual([])
  expect(await linkedFiles(outside, outside, dir)).toEqual(['own.txt'])
  await writeFile(join(dir, 'own.txt!'), 'punctuated')
  expect(await linkedFiles(inside, inside, dir)).toEqual(['own.txt!'])
})

it.each([
  ['請比較 @recap.txt 和 @own.txt。', ['recap.txt', 'own.txt']],
  ['看 @recap.txt，和 @own.txt！', ['recap.txt', 'own.txt']],
  ['（見 @own.txt）', ['own.txt']],
  ['「@own.txt」', ['own.txt']],
  ['@own.txt.', ['own.txt']],
  ['@note。.txt', ['note。.txt']],
  ['@note。.txt，和', ['note。.txt']],
  ['@報告（草稿），請看，謝謝。', ['報告（草稿）']],
  ['@報告（夾），請看', []],
  ['@報告(1)，請看', ['報告(1)']],
  ['@own.txt（重要）請看', ['own.txt']],
  ['@own.txt和', []]
])('resolves file mentions in %s', async (text, expected) => {
  const { dir } = await files()
  await writeFile(join(dir, 'note。.txt'), 'note')
  // Why: a shorter `note` must not win over the real name that holds a CJK mark.
  await writeFile(join(dir, 'note'), 'decoy')
  await writeFile(join(dir, '報告（草稿）'), 'draft')
  await mkdir(join(dir, '報告（夾）'))
  await writeFile(join(dir, '報告(1)'), 'copy')
  await writeFile(join(dir, '報告'), 'decoy')
  const message = user(text)
  expect(await linkedFiles(message, message, dir)).toEqual(expected)
})
