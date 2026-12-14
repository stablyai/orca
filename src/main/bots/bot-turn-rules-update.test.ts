import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { localBotHomeFilesystem } from './bot-home'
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

    // First turn targeting B (the normal upgrade/rename-resume turn) still sends the short diff A -> B,
    // which yields B whether the provider holds A or already replaced its prompt with B.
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

    // 3. Compaction may now have replaced the provider prompt with B. Renaming back to A must NOT
    // send OPENING_COPY (which would tell a provider holding B to keep B); it sends the full text.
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

    // 4. Changing to a third rules text C while {A, B} is ambiguous also sends the full text, not
    // a diff against A that could leave B-only changes intact.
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

it('never relies on a saved opening for shared-folder compaction agents (Hermes)', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bot-rules-copies-'))
  try {
    const copies = createBotRulesCopies(localBotHomeFilesystem, folder)
    const openingA = rules('English', 'short', 'Scout')
    const renamedB = rules('English', 'short', 'Ranger')

    // Even if a stale opening was left on disk from an earlier build, a shared-folder agent clears it
    // and always sends the full rules text.
    await copies.keep(botRulesKey(openingA), `Your name is Scout.\n\n${openingA.block}`)
    await copies.opened('s-hermes', botRulesKey(openingA))
    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'shared' },
      copies,
      { sessionId: 's-hermes', created: true }
    )
    expect(await copies.opening('s-hermes')).toBeNull()

    const update = await withBotRulesUpdate(
      {
        ...openingA,
        held: botRulesKey(renamedB),
        recorded: botRulesKey(renamedB),
        rebuilt: false,
        replacedAfterOpen: 'shared'
      },
      undefined,
      null,
      () => {},
      copies,
      's-hermes'
    )
    expect(update?.text).toContain(SAME)
    expect(update?.text).not.toContain('again exactly the copy at the start')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('fails closed if recording a divergent resume cannot be written', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bot-rules-copies-'))
  try {
    let failSessionWrite = false
    const copies = createBotRulesCopies(
      {
        ...localBotHomeFilesystem,
        writeText: (path, text, options) => {
          if (failSessionWrite && path.includes('/sessions/')) {
            return Promise.reject(new Error('disk read-only'))
          }
          return localBotHomeFilesystem.writeText(path, text, options)
        }
      },
      folder
    )
    const openingA = rules('English', 'short', 'Scout')
    const renamedB = rules('English', 'short', 'Ranger')

    botLaunchedInstructions(
      { ...openingA, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-fail', created: true }
    )
    expect(await copies.opening('s-fail')).toEqual({
      opened: botRulesKey(openingA),
      resumed: null
    })

    failSessionWrite = true
    botLaunchedInstructions(
      { ...renamedB, held: null, recorded: null, rebuilt: false, replacedAfterOpen: 'resume' },
      copies,
      { sessionId: 's-fail', created: false }
    )
    expect(await copies.opening('s-fail')).toBeNull()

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
      's-fail'
    )
    expect(backToA?.text).toContain(SAME)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
