import { expect, it } from 'vitest'
import { buildBotPreamble } from './bot-preamble'
import { botTurnHomeUpdate, clearedBotTurnFiles, launchedBotTurnGiven } from './bot-turn-given'

it('keeps fact bodies out of opted-in launches, edits and post-compaction resends', () => {
  const soul = 'My bot\r\n<!-- orca:memory-on-demand -->\r\n'
  const files = { soul, memory: '## Travel\n- private destination' }
  const bot = { name: 'Example', agent: 'codex' as const, ...files }
  expect(buildBotPreamble({ ...bot, soul: null })).toContain('private destination')
  const prompt = buildBotPreamble(bot)
  expect(prompt).toContain('## Travel')
  expect(prompt).not.toContain('private destination')

  const entry = launchedBotTurnGiven({
    botId: 'example',
    folder: '.',
    files,
    delivered: true,
    memoryRecord: 0,
    skillProjects: null,
    prior: undefined,
    resumed: false,
    orcaRules: {
      block: '',
      name: bot.name,
      agent: bot.agent,
      delivered: true,
      recorded: null,
      rebuilt: false
    }
  })
  const topic = (text: string) => new Map([['trip.md', { fingerprint: text, text }]])
  const changed = { ...files, memory: '## Trips\n- private hotel' }
  for (const state of [entry, { ...entry, ...clearedBotTurnFiles(entry) }]) {
    const update = botTurnHomeUpdate(
      { ...state, topics: topic('- private train') },
      changed,
      topic('- private flight'),
      1,
      true
    )
    const notice = update.updates.join('\n')
    expect(notice).toContain('## Trips')
    expect(notice).toContain('trip.md')
    expect(notice).not.toContain('private')
    const next = { ...state, ...update.given() }
    expect(
      botTurnHomeUpdate(next, changed, topic('- private flight'), 1, true).updates.every(
        (x) => x === null
      )
    ).toBe(true)
  }
})
