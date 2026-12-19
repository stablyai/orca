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
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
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
  turnEndWaitMs?: number,
  folder = FOLDER,
  options?: {
    orcaRules?: typeof HELD_BOT_RULES
    failReplace?: () => void
    unansweredNote?: () => Promise<null>
  }
) {
  const files = new Map<string, string>([[join(folder, 'SOUL.md'), 'Be brief.']])
  if (memory !== null) {
    files.set(join(folder, 'MEMORY.md'), memory)
  }
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    listNames: async (dir: string) =>
      [...files.keys()].filter((path) => dirname(path) === dir).map((path) => basename(path)),
    replaceText: async (path: string, expected: string, text: string) => {
      if (options?.failReplace) {
        options.failReplace()
        throw new Error('EACCES: permission denied')
      }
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
  const activePeers = new Set<string>()
  const chats = {
    ...NO_BOT_CHAT_JOURNAL,
    turnsRanSince: async (sessionIds: readonly string[]) =>
      sessionIds.filter((id) => activePeers.has(id))
  }
  const context = createBotTurnContext(
    fs,
    undefined,
    chats,
    undefined,
    undefined,
    undefined,
    undefined,
    options?.unansweredNote,
    undefined,
    turnEndWaitMs
  )
  const items: AgentJournalRenderItem[] = []
  let seq = 0
  let turnCounter = 0

  const launch = async (resumed: boolean, sessionId = 's1') => {
    context.launched(
      sessionId,
      'b1',
      folder,
      {
        soul: files.get(join(folder, 'SOUL.md')) ?? null,
        memory: files.get(join(folder, 'MEMORY.md')) ?? null
      },
      !resumed,
      options?.orcaRules ?? HELD_BOT_RULES,
      resumed
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  return {
    write: (name: string, text: string) => files.set(join(folder, name), text),
    remove: (name: string) => files.delete(join(folder, name)),
    start: () => launch(false),
    startPeer: async (sessionId = 's-peer') => {
      activePeers.add(sessionId)
      await launch(false, sessionId)
    },
    resume: () => launch(true),
    compacted: () => context.compacted?.('s1'),
    plan: async (
      message = OWNER_MESSAGE,
      taken: boolean | { instructionsRecorded: boolean } = true,
      held?: string | null
    ) => {
      const plan = await context.plan('s1', message, held)
      if (taken && plan) {
        plan.given(typeof taken === 'boolean' ? TAKEN : taken)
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
      bodies: readonly (
        | AgentJournalItemBody
        | { itemId: string; body: AgentJournalItemBody; sequence?: number }
      )[],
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
      const added: AgentJournalRenderItem[] = []
      for (const entry of [...bodies, turnBody]) {
        const hasMeta = 'itemId' in entry
        const itemSeq = hasMeta && entry.sequence !== undefined ? entry.sequence : ++seq
        if (itemSeq > seq) {
          seq = itemSeq
        }
        const row: AgentJournalRenderItem = {
          itemId: hasMeta ? entry.itemId : `i-${itemSeq}`,
          revision: 1,
          sequence: itemSeq,
          observedAt: turnCounter * 100,
          body: hasMeta ? entry.body : entry,
          turnScope: { kind: 'thread' }
        }
        items.push(row)
        added.push(row)
      }
      const snapshot = [...items]
      const turnSnapshot = [...added]
      const head = seq
      context.turnEnded?.('s1', turnId, async (since) => {
        if (options?.gate) {
          await options.gate
        }
        const selected =
          since === null
            ? snapshot
            : [
                ...turnSnapshot.filter((item) => item.sequence <= since),
                ...snapshot.filter((item) => item.sequence > since)
              ]
        return {
          items: selected,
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

  // Deleting or moving a skill out of skills/ does not leave a durable lesson.
  const withDeletedSkill = harness()
  await withDeletedSkill.start()
  await withDeletedSkill.plan()
  await withDeletedSkill.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    {
      kind: 'tool-call',
      name: 'apply_patch',
      input: '*** Begin Patch\n*** Delete File: skills/deploy/SKILL.md\n*** End Patch',
      state: 'completed'
    }
  ])
  expect((await withDeletedSkill.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  const withMovedOutSkill = harness()
  await withMovedOutSkill.start()
  await withMovedOutSkill.plan()
  await withMovedOutSkill.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    {
      kind: 'tool-call',
      name: 'apply_patch',
      input:
        '*** Begin Patch\n*** Update File: skills/deploy/SKILL.md\n*** Move to: notes/old-deploy.md\n@@\n-old\n+new\n*** End Patch',
      state: 'completed'
    }
  ])
  expect((await withMovedOutSkill.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // A companion diff with a missing or failed owner does not suppress; a completed owner
  // (even when opened before `since`) does suppress.
  const skillPath = join(FOLDER, 'skills/deploy/SKILL.md')
  const withMissingOwnerCompanionDiff = harness()
  await withMissingOwnerCompanionDiff.start()
  await withMissingOwnerCompanionDiff.plan()
  await withMissingOwnerCompanionDiff.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    {
      itemId: companionDiffItemId('call-missing', skillPath),
      body: {
        kind: 'diff',
        path: skillPath,
        patch: payload('+# Deploy\n')
      }
    }
  ])
  expect((await withMissingOwnerCompanionDiff.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  const withPreCursorCompletedOwner = harness()
  await withPreCursorCompletedOwner.start()
  await withPreCursorCompletedOwner.plan()
  // Advance scannedThrough cursor first.
  await withPreCursorCompletedOwner.endTurn([OWNER_MESSAGE])
  // Simulate an owner call opened before the cursor (`sequence: 1`) whose companion diff landed after.
  await withPreCursorCompletedOwner.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    {
      itemId: 'tool-pre-cursor',
      sequence: 1,
      body: {
        kind: 'tool-call',
        callId: 'call-pre',
        name: 'acp_edit',
        input: {},
        state: 'completed'
      }
    },
    {
      itemId: companionDiffItemId('call-pre', skillPath),
      body: {
        kind: 'diff',
        path: skillPath,
        patch: payload('+# Deploy\n')
      }
    }
  ])
  expect(await withPreCursorCompletedOwner.plan()).toBeNull()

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
  // First rewind clears pending; simulate receipt write failure so orcaRules.recorded stays null.
  expect(
    (await rewound.plan(OWNER_MESSAGE, { instructionsRecorded: false }, null))?.text ?? ''
  ).not.toContain(BOT_FAILED_TURN_LESSON_NOTE)
  // Another failure followed by a second in-place rewind must still clear pending.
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

  // Late turn-end after in-place rewind with null rules receipt must NOT re-arm the reminder.
  const rewoundNullReceipt = harness(undefined, 5, FOLDER, {
    orcaRules: { ...HELD_BOT_RULES, recorded: null }
  })
  await rewoundNullReceipt.start()
  await rewoundNullReceipt.plan()
  let releaseNullReceipt!: () => void
  const nullReceiptGate = new Promise<void>((resolve) => {
    releaseNullReceipt = resolve
  })
  await rewoundNullReceipt.endTurn([OWNER_MESSAGE, failedTool()], { gate: nullReceiptGate })
  expect((await rewoundNullReceipt.plan(OWNER_MESSAGE, true, null))?.text ?? '').not.toContain(
    BOT_FAILED_TURN_LESSON_NOTE
  )
  releaseNullReceipt()
  await new Promise((resolve) => setTimeout(resolve, 15))
  expect((await rewoundNullReceipt.plan())?.text ?? '').not.toContain(BOT_FAILED_TURN_LESSON_NOTE)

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

it('recognizes completed own topic writes during overlapping peer turns without trusting peer-only writes', async () => {
  // Own completed edit to memory/deploy.md during an overlapping peer turn suppresses the nudge
  // while keeping topic-snapshot adoption conservative (peer topic changes still surface).
  const ownTopicDuringOverlap = harness()
  await ownTopicDuringOverlap.start()
  await ownTopicDuringOverlap.startPeer()
  await ownTopicDuringOverlap.plan()
  ownTopicDuringOverlap.write('memory/deploy.md', '# Deploy\n- Retry lock timeout\n')
  ownTopicDuringOverlap.write('memory/peer.md', '# Peer\n- Note from peer chat\n')
  await ownTopicDuringOverlap.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    completedEdit(join(FOLDER, 'memory', 'deploy.md'))
  ])
  const afterOwnTopic = await ownTopicDuringOverlap.plan()
  expect(afterOwnTopic?.text ?? '').not.toContain(BOT_FAILED_TURN_LESSON_NOTE)
  expect(afterOwnTopic?.text ?? '').toContain('memory/peer.md')

  // Also works on the `!tagged` path when MEMORY.md is missing/unreadable during an overlapping turn.
  const ownTopicMissingMemory = harness(null)
  await ownTopicMissingMemory.start()
  await ownTopicMissingMemory.startPeer()
  await ownTopicMissingMemory.plan()
  ownTopicMissingMemory.write('memory/deploy.md', '# Deploy\n- Retry lock timeout\n')
  await ownTopicMissingMemory.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    completedEdit(join(FOLDER, 'memory', 'deploy.md'))
  ])
  expect((await ownTopicMissingMemory.plan())?.text ?? '').not.toContain(
    BOT_FAILED_TURN_LESSON_NOTE
  )

  // Peer-only topic writes during an overlapping turn do not suppress this chat's reminder.
  const peerOnlyTopic = harness()
  await peerOnlyTopic.start()
  await peerOnlyTopic.startPeer()
  await peerOnlyTopic.plan()
  peerOnlyTopic.write('memory/deploy.md', '# Deploy\n- Written by peer\n')
  await peerOnlyTopic.endTurn([OWNER_MESSAGE, failedTool(), completedEdit('/tmp/unrelated.txt')])
  expect((await peerOnlyTopic.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // Deleting a topic or editing memory/archive.md does not count as recording a lesson.
  const deletedOrArchiveTopic = harness()
  await deletedOrArchiveTopic.start()
  await deletedOrArchiveTopic.startPeer()
  await deletedOrArchiveTopic.plan()
  await deletedOrArchiveTopic.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    {
      kind: 'tool-call',
      name: 'apply_patch',
      input: '*** Begin Patch\n*** Delete File: memory/deploy.md\n*** End Patch',
      state: 'completed'
    },
    completedEdit(join(FOLDER, 'memory', 'archive.md'))
  ])
  expect((await deletedOrArchiveTopic.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // Solo turn deleting an existing topic on disk does NOT count as saving a lesson.
  const soloDeletedTopic = harness()
  soloDeletedTopic.write('memory/deploy.md', '# Deploy\n- old note\n')
  await soloDeletedTopic.start()
  await soloDeletedTopic.plan()
  soloDeletedTopic.remove('memory/deploy.md')
  await soloDeletedTopic.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    {
      kind: 'tool-call',
      name: 'apply_patch',
      input: '*** Begin Patch\n*** Delete File: memory/deploy.md\n*** End Patch',
      state: 'completed'
    }
  ])
  expect((await soloDeletedTopic.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // Completed prose edit to MEMORY.md during an overlapping peer turn suppresses the reminder,
  // while a peer-only MEMORY.md edit leaves the reminder armed.
  const ownMemoryDuringOverlap = harness()
  await ownMemoryDuringOverlap.start()
  await ownMemoryDuringOverlap.startPeer()
  await ownMemoryDuringOverlap.plan()
  ownMemoryDuringOverlap.write(
    'MEMORY.md',
    '# Notes\nAlways rebuild workspace packages before typecheck.\n'
  )
  await ownMemoryDuringOverlap.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    completedEdit(join(FOLDER, 'MEMORY.md'))
  ])
  expect((await ownMemoryDuringOverlap.plan())?.text ?? '').not.toContain(
    BOT_FAILED_TURN_LESSON_NOTE
  )

  const peerOnlyMemory = harness()
  await peerOnlyMemory.start()
  await peerOnlyMemory.startPeer()
  await peerOnlyMemory.plan()
  peerOnlyMemory.write('MEMORY.md', '# Peer prose\nUnrelated peer change.\n')
  await peerOnlyMemory.endTurn([OWNER_MESSAGE, failedTool(), completedEdit('/tmp/unrelated.txt')])
  expect((await peerOnlyMemory.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // When MEMORY.md tagging rejects (e.g. write permission error), the lesson reminder still arms.
  let replaceAttempts = 0
  const taggingRejected = harness(undefined, undefined, FOLDER, {
    failReplace: () => {
      replaceAttempts += 1
    }
  })
  await taggingRejected.start()
  await taggingRejected.plan()
  // Removing an existing recorded fact forces tagBotMemoryFile to restore it via replaceText.
  taggingRejected.write('MEMORY.md', '')
  await taggingRejected.endTurn([OWNER_MESSAGE, failedTool()])
  expect(replaceAttempts).toBe(1)
  expect((await taggingRejected.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
})

it('uses live pending state during plan assembly and only consumes the reminder revision carried by the accepted send', async () => {
  // 1. Live pending check: if a turn-end clears the reminder while plan reads are in flight, do not send it.
  let releaseReads!: () => void
  let readsPaused!: () => void
  const paused = new Promise<void>((resolve) => {
    readsPaused = resolve
  })
  const gate = new Promise<void>((resolve) => {
    releaseReads = resolve
  })
  let pauseOnce = true
  const liveCheck = harness(undefined, 5, FOLDER, {
    unansweredNote: async () => {
      if (pauseOnce) {
        pauseOnce = false
        readsPaused()
        await gate
      }
      return null
    }
  })
  await liveCheck.start()
  await liveCheck.endTurn([OWNER_MESSAGE, failedTool()])
  const planPromise = liveCheck.plan(OWNER_MESSAGE, true)
  await paused
  await liveCheck.endTurn([OWNER_MESSAGE, applyPatchSkill('skills/deploy/SKILL.md')])
  releaseReads()
  expect((await planPromise)?.text ?? '').not.toContain(BOT_FAILED_TURN_LESSON_NOTE)

  // 2. Revision guard: accepting a plan carrying reminder A must not consume a newer failure B that landed before taken().
  const revGuard = harness(undefined, 5)
  await revGuard.start()
  await revGuard.plan()
  await revGuard.endTurn([OWNER_MESSAGE, failedTool()])
  const planA = await revGuard.plan(OWNER_MESSAGE, false)
  expect(planA?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
  // Newer failure B arrives while planA is awaiting send acceptance.
  await revGuard.endTurn([AUTOMATION_MESSAGE, failedTool()])
  planA?.given(TAKEN)
  // Failure B stays pending for the next direct owner turn.
  expect((await revGuard.plan(OWNER_MESSAGE, true))?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
  expect(await revGuard.plan(OWNER_MESSAGE, true)).toBeNull()
})

it('resolves shell apply_patch paths against explicit cwd/workdir and preceding cd commands', async () => {
  const applyPatchOutput = payload('Success. Updated the following files:\nM memory/deploy.md\n')
  const topicPatch = (path: string) =>
    `apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: ${path}\n@@\n-old\n+new\n*** End Patch\nEOF`
  const shellPatch = (cmd: string, extra: Record<string, unknown> = {}): AgentJournalItemBody => ({
    kind: 'tool-call',
    name: 'exec_command',
    input: { cmd, ...extra },
    state: 'completed',
    output: applyPatchOutput
  })

  // Patch applied with cwd/workdir in another project must NOT suppress the reminder.
  for (const extra of [{ cwd: '/other/project' }, { workdir: '/other/project' }]) {
    const otherCwd = harness()
    await otherCwd.start()
    await otherCwd.plan()
    await otherCwd.endTurn([
      OWNER_MESSAGE,
      failedTool(),
      shellPatch(topicPatch('memory/deploy.md'), extra)
    ])
    expect((await otherCwd.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
  }

  // Patch preceded by `cd /other/project`, wrapped `bash -lc`, conditional/skipped `cd`, or piped into another dir must NOT suppress.
  for (const [cmd, extra] of [
    [`cd /other/project && ${topicPatch('memory/deploy.md')}`, {}],
    [`bash -lc "cd /other/project && ${topicPatch('memory/deploy.md')}"`, {}],
    [`cd "$OTHER_DIR" && ${topicPatch('memory/deploy.md')}`, {}],
    [`cd .. && ${topicPatch('memory/deploy.md')}`, {}],
    [`env -C /other/project ${topicPatch('memory/deploy.md')}`, {}],
    [`cd /other/project && env -C '${FOLDER}' true; ${topicPatch('memory/deploy.md')}`, {}],
    [
      `printf '*** Begin Patch\n*** Update File: memory/deploy.md\n@@\n-old\n+new\n*** End Patch\n' | env -C /other/project apply_patch`,
      {}
    ],
    [
      `printf '*** Begin Patch\n*** Update File: memory/deploy.md\n@@\n-old\n+new\n*** End Patch\n' | env -C /other#branch apply_patch`,
      {}
    ],
    [
      `printf '*** Begin Patch\n*** Update File: memory/deploy.md\n@@\n-old\n+new\n*** End Patch\n' | (cd /other/project && apply_patch)`,
      {}
    ],
    [`false && cd '${FOLDER}'; ${topicPatch('memory/deploy.md')}`, { cwd: '/other/project' }],
    [`true || cd '${FOLDER}' && ${topicPatch('memory/deploy.md')}`, { cwd: '/other/project' }],
    [`cd '${FOLDER}' || ${topicPatch('memory/deploy.md')}`, { cwd: '/other/project' }]
  ] as const) {
    const cdAway = harness()
    await cdAway.start()
    await cdAway.plan()
    await cdAway.endTurn([OWNER_MESSAGE, failedTool(), shellPatch(cmd, extra)])
    expect((await cdAway.plan())?.text).toContain(BOT_FAILED_TURN_LESSON_NOTE)
  }

  // Patch run inside the bot folder (directly, after a subshell cd, via `cd memory`, `cd` back,
  // scoped earlier `env -C`, commented-out `cd`, or followed by a second patch in another dir) DOES suppress.
  for (const [cmd, extra] of [
    [topicPatch('memory/deploy.md'), { cwd: FOLDER }],
    [`(cd /other/project && ls) && ${topicPatch('memory/deploy.md')}`, {}],
    [`cd memory && ${topicPatch('deploy.md')}`, {}],
    [`cd '${FOLDER}' && ${topicPatch('memory/deploy.md')}`, { cwd: '/other/project' }],
    [`echo ok && cd '${FOLDER}' && ${topicPatch('memory/deploy.md')}`, { cwd: '/other/project' }],
    [`cd /other/project && ${topicPatch(`${FOLDER}/memory/deploy.md`)}`, {}],
    [`env -C /other/project true; ${topicPatch('memory/deploy.md')}`, {}],
    [`# note; cd /other/project\n${topicPatch('memory/deploy.md')}`, {}],
    [`${topicPatch('memory/deploy.md')}\ncd /other/project && ${topicPatch('README.md')}`, {}],
    [
      `printf '*** Begin Patch\n*** Update File: memory/deploy.md\n@@\n-old\n+new\n*** End Patch\n' | apply_patch\ncd /other/project && ${topicPatch('README.md')}`,
      {}
    ],
    [
      `printf '*** Begin Patch\n*** Update File: memory/deploy.md\n@@\n-old\n+new\n*** End Patch\n' | (cd '${FOLDER}' && apply_patch)`,
      { cwd: '/other/project' }
    ]
  ] as const) {
    const inBotHome = harness()
    await inBotHome.start()
    await inBotHome.plan()
    await inBotHome.endTurn([OWNER_MESSAGE, failedTool(), shellPatch(cmd, extra)])
    expect(await inBotHome.plan()).toBeNull()
  }

  // PowerShell `Set-Location` preserves Windows backslashes instead of stripping them as POSIX escapes.
  const winFolder = 'C:\\home\\bot'
  const winSkillPatch = `apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: skills/deploy/SKILL.md\n+# Deploy\n*** End Patch\nEOF`
  for (const cmd of [
    `Set-Location C:\\home\\bot; ${winSkillPatch}`,
    `Set-Location -Path C:\\home\\bot\\; ${winSkillPatch}`,
    `sl "C:\\home\\bot"; ${winSkillPatch}`
  ]) {
    const psChat = harness(undefined, undefined, winFolder)
    await psChat.start()
    await psChat.plan()
    await psChat.endTurn([
      OWNER_MESSAGE,
      failedTool(),
      shellPatch(cmd, { cwd: 'C:\\other\\project' })
    ])
    expect(await psChat.plan()).toBeNull()
  }

  // POSIX backslash escapes remain intact for explicit bash/POSIX commands on any host OS.
  const spaceFolder = '/home/me/my bot'
  const posixEscaped = harness(undefined, undefined, spaceFolder)
  await posixEscaped.start()
  await posixEscaped.plan()
  await posixEscaped.endTurn([
    OWNER_MESSAGE,
    failedTool(),
    shellPatch(`bash -lc "cd /home/me/my\\ bot && ${topicPatch('memory/deploy.md')}"`, {
      cwd: '/other/project'
    })
  ])
  expect(await posixEscaped.plan()).toBeNull()
})
