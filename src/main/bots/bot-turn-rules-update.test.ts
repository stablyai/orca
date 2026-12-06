import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { localBotHomeFilesystem } from './bot-home'
import { createBotRulesCopies } from './bot-rules-copies'
import { botLaunchedInstructions, botRulesKey, withBotRulesUpdate } from './bot-turn-rules-update'

const SAME = `- Hand code work to a worker. ${'Every word here stays as it was. '.repeat(12)}`

const rules = (language: string, length: string) => ({
  name: 'Scout',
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

    // The conversation opens new with `opening`; a resumed open would leave it as it was.
    botLaunchedInstructions({ ...opening, held: null, recorded: null, rebuilt: false }, copies, {
      sessionId: 's1',
      created: true
    })
    for (let tries = 0; tries < 100 && !(await copies.openedWith('s1')); tries++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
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
