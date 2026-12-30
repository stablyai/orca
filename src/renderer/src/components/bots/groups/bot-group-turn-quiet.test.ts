import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { quietBotAnswer } from '#shared/bot-quiet-result'

const row = {
  botAnswer: true,
  streaming: false,
  inAutomationTurn: false,
  inActingTurn: false
}

it('reports Nothing to report for a completed quiet room turn', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'src/renderer/src/components/bots/groups/BotGroupTurn.tsx'),
    'utf8'
  )
  expect(source).toContain('partialTurnKey: subagentOpen ? undefined : turn.operationId')

  expect(quietBotAnswer('NO_REPLY', row)).toEqual({
    quiet: true,
    words: '',
    nothingToReport: true
  })
  const en = JSON.parse(
    readFileSync(resolve(process.cwd(), 'src/renderer/src/i18n/locales/en.json'), 'utf8')
  ) as { bots: { chat: { nothingToReport: string } } }
  expect(en.bots.chat.nothingToReport).toBe('Nothing to report')
})

it('keeps active turns and real answers out of the quiet display', () => {
  expect(quietBotAnswer('NO_REPLY', { ...row, streaming: true }).nothingToReport).toBe(false)
  expect(quietBotAnswer('The answer is 4.', row)).toEqual({
    quiet: false,
    words: 'The answer is 4.',
    nothingToReport: false
  })
})
