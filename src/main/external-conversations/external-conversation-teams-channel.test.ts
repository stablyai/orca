import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { readThreadMute } from './external-conversation-link-writes'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { ConversationKey } from './external-conversation-types'
import { SlackMirror } from './slack-mirror'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-teams-channel-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const KEY: ConversationKey = {
  source: 'teams',
  externalId: 'pQ3kX0mZr8uB1cVwYt5nLs7aDf2gHj4KqWe6RxTyUiO'
}
const askedIn = (kind: ConnectorAsker['place']['kind']): ConnectorAsker => ({
  userId: '33333333-3333-4333-8333-333333333333',
  role: 'member',
  place: { kind, id: '19:orchard@thread.tacv2' },
  text: 'hello',
  context: []
})

/** A Teams chat an automation began, so nothing said yet where it is. */
async function begunByAutomation() {
  const store = createStore()
  const group = store.createProjectGroup({
    name: 'Bots',
    parentPath: testState.dir,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = store.createFolderWorkspace({
    projectGroupId: group.id,
    folderPath: testState.dir
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: noting where a chat is reads only these.
  const mirror = new SlackMirror({
    store,
    cloud: () => null,
    botSetting: () => undefined,
    signal: new AbortController().signal
  } as unknown as ConstructorParameters<typeof SlackMirror>[0])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linking a chat reads only these.
  const seam = new ExternalConversationSeam({
    store,
    slackMirror: () => mirror,
    onWorkspaceRemoved: () => () => {}
  } as unknown as ConstructorParameters<typeof ExternalConversationSeam>[0])
  const chat = {
    worktreeId: folderWorkspaceKey(folder.id),
    sessionId: 'sess-1',
    agent: 'claude' as const,
    bot: { kind: 'bot' as const, botId: 'bot1' }
  }
  seam.linkChat(KEY, chat)
  return { chat, seam, inChannel: () => readThreadMute(store, KEY) }
}

it('learns from a later message that a chat it already had is in a channel, and keeps that', async () => {
  const { chat, seam, inChannel } = await begunByAutomation()
  expect(inChannel()).not.toHaveProperty('teamsChannel')
  seam.linkChat(KEY, chat, 'hello', askedIn('channel'))
  expect(inChannel()).toMatchObject({ teamsChannel: true })
  // Another run moves the thread to a new chat.
  seam.linkChat(KEY, { ...chat, sessionId: 'sess-2' })
  expect(inChannel()).toMatchObject({ teamsChannel: true })
})

it.each(['direct_message', 'group_message'] as const)(
  'never takes a %s for a channel',
  async (kind) => {
    const { chat, seam, inChannel } = await begunByAutomation()
    seam.linkChat(KEY, chat, 'hello', askedIn(kind))
    expect(inChannel()).not.toHaveProperty('teamsChannel')
  }
)
