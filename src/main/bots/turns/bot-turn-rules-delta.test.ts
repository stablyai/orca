import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { createBotRulesCopies } from './bot-rules-copies'
import { botLaunchedInstructions, botRulesKey, withBotRulesUpdate } from './bot-turn-rules-update'

const SAME = `- Hand code work to a worker. ${'Every word here stays as it was. '.repeat(12)}`

const rules = (language: string, length: string, name = 'Scout') => ({
  name,
  block: `## Tools\n\n${SAME}\n\n## Rules\n\n- Answer in ${language}.\n- Keep it ${length}.\n${SAME}`
})

it('sends what differs from the text the conversation was opened with, else the whole text', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bot-rules-copies-'))
  try {
    const copies = createBotRulesCopies(localBotHomeFilesystem, folder)
    const opening = rules('English', 'short')
    const update = async (held: { block: string; name: string }): Promise<string> => {
      const key = botRulesKey(held)
      const now = rules('German', 'long')
      const plan = await withBotRulesUpdate(
        { ...now, held: key, recorded: key, rebuilt: false },
        undefined,
        null,
        () => {},
        copies,
        's1'
      )
      expect(plan?.instructionsKey).toBe(botRulesKey(now))
      return plan?.text ?? ''
    }

    // No opening known for the session: the whole text.
    expect(await update(rules('German', 'short'))).toContain(SAME)

    // The conversation opens new with `opening`; a resumed open on a stable provider leaves it.
    botLaunchedInstructions({ ...opening, held: null, recorded: null, rebuilt: false }, copies, {
      sessionId: 's1',
      created: true
    })
    expect(await copies.opening('s1')).toEqual({ opened: botRulesKey(opening), resumed: null })

    // The chat last took an update to German, which a compaction may have dropped: this one says
    // every line that differs from the opening, not only the one since.
    const change = await update(rules('German', 'short'))
    expect(change).toContain('## Rules\nReplace:\n- Answer in English.\n- Keep it short.\nWith:')
    expect(change).toContain('- Answer in German.\n- Keep it long.')
    expect(change).not.toContain(SAME)

    // Back to the opening, after the chat took a later update: it is told so, briefly.
    const back = await withBotRulesUpdate(
      { ...opening, held: botRulesKey(rules('German', 'long')), recorded: null, rebuilt: false },
      undefined,
      null,
      () => {},
      copies,
      's1'
    )
    expect(back?.text).toMatch(/^\[Orca rules update: .*the copy at the start of your instructions/)
    expect(back?.text).not.toContain(SAME)

    // An opening copy that doesn't hash to its key counts for nothing.
    const copy = join(folder, `${botRulesKey(opening)}.md`)
    await writeFile(copy, (await readFile(copy, 'utf8')).replace('English', 'French'))
    expect(await update(rules('German', 'short'))).toContain(SAME)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('anchors inserted lines unambiguously and falls back to full text on ambiguous or moved lines', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bot-rules-copies-'))
  try {
    const copies = createBotRulesCopies(localBotHomeFilesystem, folder)
    const opening = {
      name: 'Scout',
      block: `## Tools\n\n${SAME}\n\n## Rules\n\n- First rule.\n- Second rule.\n${SAME}`
    }
    botLaunchedInstructions({ ...opening, held: null, recorded: null, rebuilt: false }, copies, {
      sessionId: 's-anchor',
      created: true
    })
    const send = async (block: string) => {
      const now = { name: 'Scout', block }
      const plan = await withBotRulesUpdate(
        { ...now, held: botRulesKey(opening), recorded: botRulesKey(opening), rebuilt: false },
        undefined,
        null,
        () => {},
        copies,
        's-anchor'
      )
      return plan?.text ?? ''
    }

    // Continuation line between two rules is anchored with `After:`.
    const between = await send(
      `## Tools\n\n${SAME}\n\n## Rules\n\n- First rule.\n  Continuation detail.\n- Second rule.\n${SAME}`
    )
    expect(between).toContain('## Rules\nAfter:\n- First rule.\nAdd:\n  Continuation detail.')
    expect(between).not.toContain(SAME)

    // Insertion before the first rule in a section is anchored with `Before:`.
    const beforeFirst = await send(
      `## Tools\n\n${SAME}\n\n## Rules\n\n  Intro note.\n- First rule.\n- Second rule.\n${SAME}`
    )
    expect(beforeFirst).toContain('## Rules\nBefore:\n- First rule.\nAdd:\n  Intro note.')
    expect(beforeFirst).not.toContain(SAME)

    // Moving a line across sections falls back to the full text rather than split Remove + Add.
    const moved = await send(
      `## Tools\n\n${SAME}\n- First rule.\n\n## Rules\n\n- Second rule.\n${SAME}`
    )
    expect(moved).toContain(SAME)

    // Inserting next to duplicate lines in the same section cannot be uniquely anchored -> full text.
    const dupOpening = {
      name: 'Scout',
      block: `## Tools\n\n${SAME}\n\n## Rules\n\n- Repeated.\n- Repeated.\n${SAME}`
    }
    botLaunchedInstructions({ ...dupOpening, held: null, recorded: null, rebuilt: false }, copies, {
      sessionId: 's-dup',
      created: true
    })
    const dupPlan = await withBotRulesUpdate(
      {
        name: 'Scout',
        block: `## Tools\n\n${SAME}\n\n## Rules\n\n- Repeated.\n  Which one?\n- Repeated.\n${SAME}`,
        held: botRulesKey(dupOpening),
        recorded: botRulesKey(dupOpening),
        rebuilt: false
      },
      undefined,
      null,
      () => {},
      copies,
      's-dup'
    )
    expect(dupPlan?.text).toContain(SAME)

    // Replacing or removing one of two identical lines would name both: full text as well.
    for (const [label, changed] of [
      ['replace', '- Repeated.\n- Changed.'],
      ['remove', '- Repeated.']
    ] as const) {
      const repeatPlan = await withBotRulesUpdate(
        {
          name: 'Scout',
          block: `## Tools\n\n${SAME}\n\n## Rules\n\n${changed}\n${SAME}`,
          held: botRulesKey(dupOpening),
          recorded: botRulesKey(dupOpening),
          rebuilt: false
        },
        undefined,
        null,
        () => {},
        copies,
        's-dup'
      )
      expect(repeatPlan?.text, label).toContain(SAME)
      expect(repeatPlan?.text, label).not.toMatch(/Replace:|Remove:/)
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('sends the whole text when a resume-replaceable agent (Claude) can hold a later launch prompt', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bot-rules-copies-'))
  try {
    const copies = createBotRulesCopies(localBotHomeFilesystem, folder)
    const openingA = rules('English', 'short', 'Scout')
    const renamedB = rules('English', 'short', 'Ranger')
    const renamedC = rules('German', 'short', 'Guide')

    // 1. Open new as Scout (A), then resume unchanged as Scout (A): opening stays exact.
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-claude', created: true }
    )
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-claude', created: false }
    )
    expect(await copies.opening('s-claude')).toEqual({
      opened: botRulesKey(openingA),
      resumed: null
    })

    // In-process rename back to A without a divergent resume still safely uses OPENING_COPY.
    const backBeforeResume = await withBotRulesUpdate(
      {
        ...openingA,
        held: botRulesKey(renamedB),
        recorded: botRulesKey(renamedB),
        rebuilt: false,
        replacedAfterOpen: 'resume'
      },
      undefined,
      null,
      () => {},
      copies,
      's-claude'
    )
    expect(backBeforeResume?.text).toMatch(
      /^\[Orca rules update: .*are again exactly the copy at the start of your instructions/
    )

    // 2. Rename to Ranger (B) and resume: provider now holds either A or B.
    botLaunchedInstructions(
      { ...renamedB, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-claude', created: false }
    )
    expect(await copies.opening('s-claude')).toEqual({
      opened: botRulesKey(openingA),
      resumed: botRulesKey(renamedB)
    })

    // First turn targeting B (the normal upgrade/rename-resume turn) still sends the short diff A -> B.
    const toB = await withBotRulesUpdate(
      {
        ...renamedB,
        held: botRulesKey(openingA),
        recorded: botRulesKey(openingA),
        rebuilt: false,
        replacedAfterOpen: 'resume'
      },
      undefined,
      null,
      () => {},
      copies,
      's-claude'
    )
    expect(toB?.text).toContain(
      'Replace:\nYour name is Scout. If SOUL.md names you differently, use Scout.\nWith:\nYour name is Ranger. If SOUL.md names you differently, use Ranger.'
    )
    expect(toB?.text).not.toContain(SAME)

    // 3. Compaction may now have replaced the provider prompt with B. Renaming back to A sends full text.
    const backToA = await withBotRulesUpdate(
      {
        ...openingA,
        held: botRulesKey(renamedB),
        recorded: botRulesKey(renamedB),
        rebuilt: false,
        replacedAfterOpen: 'resume'
      },
      undefined,
      null,
      () => {},
      copies,
      's-claude'
    )
    expect(backToA?.text).not.toContain('again exactly the copy at the start')
    expect(backToA?.text).toContain(SAME)
    expect(backToA?.text).toContain('Your name is Scout.')

    // 4. Changing to a third rules text C while {A, B} is ambiguous also sends the full text.
    const toC = await withBotRulesUpdate(
      {
        ...renamedC,
        held: botRulesKey(renamedB),
        recorded: botRulesKey(renamedB),
        rebuilt: false,
        replacedAfterOpen: 'resume'
      },
      undefined,
      null,
      () => {},
      copies,
      's-claude'
    )
    expect(toC?.text).toContain(SAME)
    expect(toC?.text).toContain('Your name is Guide.')

    // 5. A second divergent resume drops the remembered opening so later turns keep sending full text.
    botLaunchedInstructions(
      { ...renamedC, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-claude', created: false }
    )
    expect(await copies.opening('s-claude')).toBeNull()

    // 6. Opening a fresh conversation resets the remembered opening cleanly.
    botLaunchedInstructions(
      { ...renamedC, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-claude', created: true }
    )
    expect(await copies.opening('s-claude')).toEqual({
      opened: botRulesKey(renamedC),
      resumed: null
    })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('never relies on a saved opening for shared-folder agents (Hermes, Goose, Gemini)', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bot-rules-copies-'))
  try {
    const copies = createBotRulesCopies(localBotHomeFilesystem, folder)
    const openingA = rules('English', 'short', 'Scout')
    const renamedB = rules('English', 'short', 'Ranger')

    for (const [sessionId, rebuilt] of [
      ['s-hermes', false],
      ['s-goose', true]
    ] as const) {
      await copies.keep(botRulesKey(openingA), `Your name is Scout.\n\n${openingA.block}`)
      await copies.opened(sessionId, botRulesKey(openingA))
      botLaunchedInstructions(
        { ...openingA, held: null, recorded: null, rebuilt, replacedAfterOpen: 'shared' },
        copies,
        { sessionId, created: true }
      )
      expect(await copies.opening(sessionId)).toBeNull()

      const update = await withBotRulesUpdate(
        {
          ...openingA,
          held: botRulesKey(renamedB),
          recorded: botRulesKey(renamedB),
          rebuilt,
          replacedAfterOpen: 'shared'
        },
        undefined,
        null,
        () => {},
        copies,
        sessionId
      )
      expect(update?.text).toContain(SAME)
      expect(update?.text).not.toContain('again exactly the copy at the start')
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('durably invalidates stale openings on write, read, and delete failures (including across restarts)', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bot-rules-copies-'))
  try {
    const sessionsDir = join(folder, 'sessions')
    let failSessionWrite = false
    let failSessionRead = false
    let failSessionRemove = false
    const copies = createBotRulesCopies(
      {
        ...localBotHomeFilesystem,
        readText: (path) =>
          failSessionRead && dirname(path) === sessionsDir
            ? Promise.resolve(null)
            : localBotHomeFilesystem.readText(path),
        replaceBytes: (path, bytes) =>
          failSessionWrite && dirname(path) === sessionsDir
            ? Promise.reject(new Error('disk full'))
            : localBotHomeFilesystem.replaceBytes(path, bytes),
        removeTree: (path) =>
          failSessionRemove && dirname(path) === sessionsDir
            ? Promise.reject(new Error('permission denied'))
            : localBotHomeFilesystem.removeTree(path)
      },
      folder
    )
    const openingA = rules('English', 'short', 'Scout')
    const renamedB = rules('English', 'short', 'Ranger')

    // 1. Failed divergent resume write removes stale A from disk first, so a restarted store also sees null.
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-resume-fail', created: true }
    )
    expect(await copies.opening('s-resume-fail')).toEqual({
      opened: botRulesKey(openingA),
      resumed: null
    })
    failSessionWrite = true
    botLaunchedInstructions(
      { ...renamedB, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-resume-fail', created: false }
    )
    expect(await copies.opening('s-resume-fail')).toBeNull()
    const afterRestart = createBotRulesCopies(localBotHomeFilesystem, folder)
    expect(await afterRestart.opening('s-resume-fail')).toBeNull()
    failSessionWrite = false

    // 2. Failed opened() replacement removes stale A from disk before attempting to write B.
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-open-fail', created: true }
    )
    expect(await copies.opening('s-open-fail')).toEqual({
      opened: botRulesKey(openingA),
      resumed: null
    })
    failSessionWrite = true
    botLaunchedInstructions(
      { ...renamedB, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-open-fail', created: true }
    )
    expect(await copies.opening('s-open-fail')).toBeNull()
    expect(await afterRestart.opening('s-open-fail')).toBeNull()
    failSessionWrite = false

    // 3. Transient read error on resume (readText null, fileMissing false) removes stale A rather than no-oping.
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-read-fail', created: true }
    )
    expect(await copies.opening('s-read-fail')).toEqual({
      opened: botRulesKey(openingA),
      resumed: null
    })
    failSessionRead = true
    botLaunchedInstructions(
      { ...renamedB, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-read-fail', created: false }
    )
    expect(await copies.opening('s-read-fail')).toBeNull()
    failSessionRead = false
    expect(await copies.opening('s-read-fail')).toBeNull()
    expect(await afterRestart.opening('s-read-fail')).toBeNull()

    // 4. A record that cannot be removed is overwritten with one that names no key, so a restarted
    // store does not trust it either.
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-remove-fail', created: true }
    )
    expect(await copies.opening('s-remove-fail')).toEqual({
      opened: botRulesKey(openingA),
      resumed: null
    })
    failSessionRemove = true
    await copies.forget('s-remove-fail')
    expect(await copies.opening('s-remove-fail')).toBeNull()
    expect(
      await createBotRulesCopies(localBotHomeFilesystem, folder).opening('s-remove-fail')
    ).toBe(null)

    // A divergent resume that cannot remove the record still narrows it for a restarted store,
    // since the overwrite works: it never reads as the stale exact opening.
    failSessionRemove = false
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-remove-resume', created: true }
    )
    failSessionRemove = true
    botLaunchedInstructions(
      { ...renamedB, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-remove-resume', created: false }
    )
    expect(await copies.opening('s-remove-resume')).toEqual({
      opened: botRulesKey(openingA),
      resumed: botRulesKey(renamedB)
    })
    expect(
      await createBotRulesCopies(localBotHomeFilesystem, folder).opening('s-remove-resume')
    ).toEqual({ opened: botRulesKey(openingA), resumed: botRulesKey(renamedB) })

    // 5. When the record can be neither removed nor overwritten, only the running host knows not to
    // trust it: that is the limit of what a disk that refuses both can record.
    failSessionRemove = false
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-both-fail', created: true }
    )
    // The opening is written by a queued update: wait for it before the disk starts to refuse, or
    // the failed write alone would make the final null assertion pass.
    expect(await copies.opening('s-both-fail')).toEqual({
      opened: botRulesKey(openingA),
      resumed: null
    })
    failSessionRemove = true
    failSessionWrite = true
    await expect(copies.forget('s-both-fail')).rejects.toThrow('permission denied')
    expect(await copies.opening('s-both-fail')).toBeNull()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
