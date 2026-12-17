import { basename, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpCompanionDiffKey } from '../../shared/native-chat/tools/native-chat-companion-diff'
import { createBotTurnContext } from './bot-turn-context'
import { BOT_FAILED_TURN_LESSON_NOTE } from './bot-turn-lesson-capture'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'

const FOLDER = '/home/me/.orca/bots/scout'
const OWNER_MESSAGE: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'check deploy' }]
}
const OWNER_IMAGE_MESSAGE: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [
    { type: 'text', text: 'look at this screenshot' },
    { type: 'image-ref', path: '/tmp/screenshot.png' }
  ]
}
const companionDiffItemId = (callId: string, path: string): string =>
  agentJournalItemKey({
    provider: 'legacy',
    agent: 'copilot',
    sessionId: 's1',
    recordId: `item:p:s1:${encodeURIComponent(acpCompanionDiffKey(callId, path))}`
  })
const payload = (head: string) => ({
  head,
  byteLength: Buffer.byteLength(head, 'utf8'),
  digest: `digest:${head.length}`,
  truncated: false
})
const CONNECTOR_MESSAGE: AgentJournalMessageItem = {
  ...OWNER_MESSAGE,
  origin: 'connector'
}
const AUTOMATION_MESSAGE: AgentJournalMessageItem = {
  ...OWNER_MESSAGE,
  memorySource: 'Automation daily'
}
const MAIL_MESSAGE: AgentJournalMessageItem = {
  ...OWNER_MESSAGE,
  from: { kind: 'agent', senders: [], orchestration: null }
}

const failedTool = (endedAs?: 'interrupted' | 'unverifiable'): AgentJournalItemBody => ({
  kind: 'tool-call',
  name: 'Bash',
  input: { command: 'deploy' },
  state: 'failed',
  ...(endedAs ? { endedAs } : {})
})

const completedEdit = (filePath: string): AgentJournalItemBody => ({
  kind: 'tool-call',
  name: 'Edit',
  input: { file_path: filePath },
  state: 'completed'
})

const applyPatchSkill = (relativePath: string): AgentJournalItemBody => ({
  kind: 'tool-call',
  name: 'apply_patch',
  input: `*** Begin Patch\n*** Add File: ${relativePath}\n+# Deploy check\n*** End Patch`,
  state: 'completed'
})

function harness(
  memory: string | null = '- 2026-11-01 ships on Fridays\n',
  turnEndWaitMs?: number
) {
  const files = new Map<string, string>([[join(FOLDER, 'SOUL.md'), 'Be brief.']])
  if (memory !== null) {
    files.set(join(FOLDER, 'MEMORY.md'), memory)
  }
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    listNames: async (folder: string) =>
      [...files.keys()].filter((path) => dirname(path) === folder).map((path) => basename(path)),
    replaceText: async (path: string, expected: string, text: string) => {
      if (files.get(path) !== expected) {
        return false
      }
      files.set(path, text)
      return true
    },
    writeText: async (path: string, text: string) => {
      files.set(path, text)
      return true
    }
  }
  const context = createBotTurnContext(
    fs,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    turnEndWaitMs
  )
  const items: AgentJournalRenderItem[] = []
  let seq = 0
  let turnCounter = 0

  const launch = async (resumed: boolean) => {
    context.launched(
      's1',
      'b1',
      FOLDER,
      {
        soul: files.get(join(FOLDER, 'SOUL.md')) ?? null,
        memory: files.get(join(FOLDER, 'MEMORY.md')) ?? null
      },
      !resumed,
      HELD_BOT_RULES,
      resumed
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  return {
    write: (name: string, text: string) => files.set(join(FOLDER, name), text),
    start: () => launch(false),
    resume: () => launch(true),
    compacted: () => context.compacted?.('s1'),
    plan: async (message = OWNER_MESSAGE, taken = true, held?: string | null) => {
      const plan = await context.plan('s1', message, held)
      if (taken && plan) {
        plan.given(TAKEN)
      }
      return plan
    },
    mail: async (taken = true) => {
      const plan = (await context.launchUpdate?.('s1', MAIL_MESSAGE)) ?? null
      if (taken && plan) {
        plan.given(TAKEN)
      }
      return plan
    },
    launchUpdate: async (message = OWNER_IMAGE_MESSAGE, taken = true, held?: string | null) => {
      const plan = (await context.launchUpdate?.('s1', message, held)) ?? null
      if (taken && plan) {
        plan.given(TAKEN)
      }
      return plan
    },
    endTurn: async (
      bodies: readonly (AgentJournalItemBody | { itemId: string; body: AgentJournalItemBody })[],
      options?: { gate?: Promise<void> }
    ) => {
      turnCounter += 1
      const turnId = `t-${turnCounter}`
      const turnBody: AgentJournalItemBody = {
        kind: 'turn',
        turnId,
        state: 'completed',
        requestedAt: turnCounter * 100,
        completedAt: turnCounter * 100 + 10
      }
      for (const entry of [...bodies, turnBody]) {
        seq += 1
        const item = 'itemId' in entry ? entry : { itemId: `i-${seq}`, body: entry }
        items.push({
          itemId: item.itemId,
          revision: 1,
          sequence: seq,
          observedAt: turnCounter * 100,
          body: item.body,
          turnScope: { kind: 'thread' }
        })
      }
      const snapshot = [...items]
      const head = seq
      context.turnEnded?.('s1', turnId, async (since) => {
        if (options?.gate) {
          await options.gate
        }
        return {
          items: since === null ? snapshot : snapshot.filter((item) => item.sequence > since),
          head,
          openerIds: new Map<string, string>()
        }
      })
      if (!options?.gate) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
  }
}

it('nudges the next direct owner turn once after an unrecorded tool failure, retrying if untaken', async () => {
  const chat = harness()
  await chat.start()
  expect(await chat.plan()).toBeNull()

  await chat.endTurn([OWNER_MESSAGE, failedTool()])

  // An untaken send does not consume the one-shot reminder.
  const untaken = await chat.plan(OWNER_MESSAGE, false)
  expect(untaken?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // Taken once, then cleared for following turns.
  const taken = await chat.plan(OWNER_MESSAGE, true)
  expect(taken?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
  expect(await chat.plan(OWNER_MESSAGE, true)).toBeNull()
})

it('skips the nudge when the turn recorded a lesson in MEMORY.md, memory/, or bot-owned skills/ (including apply_patch), but not external project skills/', async () => {
  const withMemory = harness()
  await withMemory.start()
  await withMemory.plan()
  withMemory.write(
    'MEMORY.md',
    '- 2026-11-01 ships on Fridays\n- 2026-11-02 use --frozen-lockfile\n'
  )
  await withMemory.endTurn([OWNER_MESSAGE, failedTool(), completedEdit(join(FOLDER, 'MEMORY.md'))])
  expect((await withMemory.plan())?.text ?? '').not.toContain(BOT_FAILED_TURN_LESSON_NOTE)

  const withTopic = harness()
  await withTopic.start()
  await withTopic.plan()
  withTopic.write(
    'memory/deploy.md',
    '# Deploy pitfalls\n\nAlways build workspace packages first.\n'
  )
  await withTopic.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    completedEdit(join(FOLDER, 'memory/deploy.md'))
  ])
  expect((await withTopic.plan())?.text ?? '').not.toContain(BOT_FAILED_TURN_LESSON_NOTE)

  const withPatchSkill = harness()
  await withPatchSkill.start()
  await withPatchSkill.plan()
  await withPatchSkill.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    applyPatchSkill('skills/deploy/SKILL.md')
  ])
  expect(await withPatchSkill.plan()).toBeNull()

  // Editing an unrelated repo's skills/<name>/SKILL.md outside bot home does not suppress the nudge.
  const withOutsideSkill = harness()
  await withOutsideSkill.start()
  await withOutsideSkill.plan()
  await withOutsideSkill.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    completedEdit('/other/project/skills/deploy/SKILL.md')
  ])
  expect((await withOutsideSkill.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // A shell command that merely quotes an apply_patch envelope without applying it does not suppress.
  const withQuotedPatch = harness()
  await withQuotedPatch.start()
  await withQuotedPatch.plan()
  await withQuotedPatch.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    {
      kind: 'tool-call',
      name: 'exec_command',
      input: {
        cmd: "printf '%s\\n' '*** Begin Patch\n*** Add File: skills/deploy/SKILL.md\n+# note\n*** End Patch'"
      },
      output: payload('*** Begin Patch\n'),
      state: 'completed'
    }
  ])
  expect((await withQuotedPatch.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // A companion diff from a failed skill edit does not suppress, whereas a completed one does.
  const skillPath = join(FOLDER, 'skills/deploy/SKILL.md')
  const withFailedCompanionDiff = harness()
  await withFailedCompanionDiff.start()
  await withFailedCompanionDiff.plan()
  await withFailedCompanionDiff.endTurn([
    OWNER_MESSAGE,
    {
      kind: 'tool-call',
      callId: 'call-fail',
      name: 'acp_edit',
      input: {},
      state: 'failed'
    },
    {
      itemId: companionDiffItemId('call-fail', skillPath),
      body: {
        kind: 'diff',
        path: skillPath,
        patch: payload('+# Deploy\n')
      }
    }
  ])
  expect((await withFailedCompanionDiff.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  const withCompletedCompanionDiff = harness()
  await withCompletedCompanionDiff.start()
  await withCompletedCompanionDiff.plan()
  await withCompletedCompanionDiff.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    {
      kind: 'tool-call',
      callId: 'call-ok',
      name: 'acp_edit',
      input: {},
      state: 'completed'
    },
    {
      itemId: companionDiffItemId('call-ok', skillPath),
      body: {
        kind: 'diff',
        path: skillPath,
        patch: payload('+# Deploy\n')
      }
    }
  ])
  expect(await withCompletedCompanionDiff.plan()).toBeNull()
})

it('delivers the nudge on direct owner image turns via launchUpdate and clears only when taken', async () => {
  const chat = harness()
  await chat.start()
  await chat.plan()
  await chat.endTurn([OWNER_MESSAGE, failedTool()])

  // Non-owner launchUpdate turns stay excluded and keep pending state.
  expect(await chat.launchUpdate(CONNECTOR_MESSAGE)).toBeNull()
  expect(await chat.launchUpdate(AUTOMATION_MESSAGE)).toBeNull()
  expect(await chat.mail()).toBeNull()

  // Untaken image turn renders the reminder without consuming it.
  const untaken = await chat.launchUpdate(OWNER_IMAGE_MESSAGE, false)
  expect(untaken?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // Taken image turn delivers and consumes the reminder.
  const taken = await chat.launchUpdate(OWNER_IMAGE_MESSAGE, true)
  expect(taken?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
  expect(await chat.launchUpdate(OWNER_IMAGE_MESSAGE, true)).toBeNull()
  expect(await chat.plan(OWNER_MESSAGE, true)).toBeNull()
})

it('still arms the nudge when MEMORY.md is missing/unreadable', async () => {
  const chat = harness(null)
  await chat.start()
  await chat.plan()
  await chat.endTurn([OWNER_MESSAGE, failedTool()])
  expect((await chat.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
})

it('ignores interrupted or unverifiable tool failures', async () => {
  const chat = harness()
  await chat.start()
  await chat.plan()

  await chat.endTurn([OWNER_MESSAGE, failedTool('interrupted')])
  expect(await chat.plan()).toBeNull()

  await chat.endTurn([OWNER_MESSAGE, failedTool('unverifiable')])
  expect(await chat.plan()).toBeNull()
})

it('does not inject on mail, connector, or automation turns and preserves pending state until an owner turn', async () => {
  const chat = harness()
  await chat.start()
  await chat.plan()
  await chat.endTurn([OWNER_MESSAGE, failedTool()])

  expect(await chat.mail()).toBeNull()
  await chat.endTurn([MAIL_MESSAGE])
  expect(await chat.plan(CONNECTOR_MESSAGE)).toBeNull()
  expect(await chat.plan(AUTOMATION_MESSAGE)).toBeNull()

  // Still delivered on the next direct owner turn (even across an idle resume).
  await chat.resume()
  const ownerTurn = await chat.plan(OWNER_MESSAGE)
  expect(ownerTurn?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
})

it('clears pending state on compaction, rewind, or /clear, and ignores stale in-flight turn ends after fresh launch', async () => {
  const compacted = harness()
  await compacted.start()
  await compacted.plan()
  await compacted.endTurn([OWNER_MESSAGE, failedTool()])
  compacted.compacted()
  expect((await compacted.plan())?.text ?? '').not.toContain(BOT_FAILED_TURN_LESSON_NOTE)

  const rewound = harness()
  await rewound.start()
  await rewound.plan()
  await rewound.endTurn([OWNER_MESSAGE, failedTool()])
  expect((await rewound.plan(OWNER_MESSAGE, true, null))?.text ?? '').not.toContain(
    BOT_FAILED_TURN_LESSON_NOTE
  )

  // A late turn-end callback from before an in-place rewind cannot re-arm the reminder.
  const rewoundLate = harness(undefined, 5)
  await rewoundLate.start()
  await rewoundLate.plan()
  let releaseRewind!: () => void
  const rewindGate = new Promise<void>((resolve) => {
    releaseRewind = resolve
  })
  await rewoundLate.endTurn([OWNER_MESSAGE, failedTool()], { gate: rewindGate })
  // In-place rewind runs after turnEndWaitMs expires while the old turn-end callback is still in flight.
  expect((await rewoundLate.plan(OWNER_MESSAGE, true, null))?.text ?? '').not.toContain(
    BOT_FAILED_TURN_LESSON_NOTE
  )
  releaseRewind()
  await new Promise((resolve) => setTimeout(resolve, 15))
  expect((await rewoundLate.plan())?.text ?? '').not.toContain(BOT_FAILED_TURN_LESSON_NOTE)

  const cleared = harness()
  await cleared.start()
  await cleared.plan()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await cleared.endTurn([OWNER_MESSAGE, failedTool()], { gate })
  // Fresh launch (/clear) happens while the prior turn-end callback is still in flight.
  await cleared.start()
  release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(await cleared.plan()).toBeNull()
})
