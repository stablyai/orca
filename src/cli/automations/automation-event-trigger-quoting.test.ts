import { expect, it } from 'vitest'
import { parseAutomationEventTrigger } from './automation-event-trigger-spec'

it('rejects unfinished or unseparated quoted filters instead of saving a different rule', () => {
  expect(() => parseAutomationEventTrigger('github.ci_failed contains="deploy')).toThrow(
    'needs a closing double quote'
  )
  expect(() => parseAutomationEventTrigger('gmail.new_email subject="deploy"label=INBOX')).toThrow(
    'needs whitespace between filters'
  )
  expect(parseAutomationEventTrigger('github.ci_failed contains="\\"deploy\\""')).toMatchObject({
    textContains: '"deploy"'
  })
})
