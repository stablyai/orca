// A compaction drops the turn messages that carried instruction updates and keeps the agent's prompt.
import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import {
  withCompactedAgentSessionContext,
  withOpenedAgentSessionInstructionsKey
} from '../runtime/agent-session/records/agent-session-instructions-receipt'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
import { TAKEN } from './bot-turn-rules.test-fixture'

const SESSION = 's1'
const SKILLS = 'Skills: deploy'
const HELLO: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hi' }]
}

async function openChat(eachStart: boolean) {
  let bot = { id: 'b1', name: 'Pip', agent: 'claude' as const, folderWorkspaceId: 'home' }
  let projects: string[] | null = null
  const files = {
    readText: async () => null,
    replaceText: async () => false,
    writeText: async () => false
  }
  const context = createBotTurnContext(
    files,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      projects: () => projects,
      launchScanned: () => null,
      listed: async (_, ids) => (ids.length > 0 ? SKILLS : null)
    },
    undefined,
    undefined,
    () => bot
  )
  let record = agentSessionRecordFixture({
    sessionId: SESSION,
    provider: 'claude',
    location: { workspaceId: folderWorkspaceKey('home'), workspaceKind: 'folder' },
    providerHandleChain: []
  })
  let resumed = false
  const start = async () => {
    await botSessionInstructions(
      context,
      [bot],
      {
        ...record,
        providerHandleChain: resumed ? [{}] : [],
        instructionsEachStart: eachStart
      },
      '/bots/pip',
      null,
      files
    )
    record = withOpenedAgentSessionInstructionsKey(
      record,
      context.launchedInstructions?.(SESSION),
      { origin: resumed ? 'resumed' : 'created' }
    )
    resumed = true
  }
  await start()
  return {
    start,
    rename: (name: string) => (bot = { ...bot, name }),
    link: () => (projects = ['p1']),
    unlink: () => (projects = []),
    compact: () => {
      context.compacted?.(SESSION)
      record = withCompactedAgentSessionContext(record)
    },
    send: async () => {
      const plan = await context.plan(SESSION, HELLO, record.instructionsKey ?? null)
      if (plan?.instructionsKey) {
        record = { ...record, instructionsKey: plan.instructionsKey }
      }
      plan?.given(TAKEN)
      const text = plan?.text ?? ''
      return {
        name: /Your name is (\w+)\./.exec(text)?.[1] ?? null,
        skills: text.includes(SKILLS),
        noSkills: text.includes('You have no skills from linked projects now')
      }
    }
  }
}

const NOTHING = { name: null, skills: false, noSkills: false }

it('sends a rename and linked skills once more after each compaction, only while they differ from the opening', async () => {
  const chat = await openChat(false)
  expect(await chat.send()).toEqual(NOTHING)
  chat.compact()
  expect(await chat.send()).toEqual(NOTHING)

  chat.rename('Juno')
  chat.link()
  expect(await chat.send()).toEqual({ ...NOTHING, name: 'Juno', skills: true })
  expect(await chat.send()).toEqual(NOTHING)
  for (let compaction = 0; compaction < 2; compaction += 1) {
    chat.compact()
    expect(await chat.send()).toEqual({ ...NOTHING, name: 'Juno', skills: true })
    expect(await chat.send()).toEqual(NOTHING)
  }

  chat.rename('Pip')
  expect((await chat.send()).name).toBe('Pip')
  chat.compact()
  expect((await chat.send()).name).toBeNull()

  // Reopened under another name, its prompt may be either launch's, so even the opening name goes again.
  chat.rename('Juno')
  await chat.start()
  expect((await chat.send()).name).toBe('Juno')
  chat.rename('Pip')
  expect((await chat.send()).name).toBe('Pip')
  chat.compact()
  expect((await chat.send()).name).toBe('Pip')
})

it('corrects a rename and linked skills undone right after a compaction, which the agent may still hold', async () => {
  const chat = await openChat(false)
  chat.rename('Juno')
  chat.link()
  await chat.send()
  chat.compact()
  chat.rename('Pip')
  chat.unlink()
  expect(await chat.send()).toEqual({ ...NOTHING, name: 'Pip', noSkills: true })
  expect(await chat.send()).toEqual(NOTHING)
})

it('an agent given its instructions at every start keeps the latest start through a compaction', async () => {
  const chat = await openChat(true)
  chat.rename('Juno')
  expect((await chat.send()).name).toBe('Juno')
  chat.compact()
  expect((await chat.send()).name).toBe('Juno')

  await chat.start()
  chat.compact()
  expect((await chat.send()).name).toBeNull()
})
