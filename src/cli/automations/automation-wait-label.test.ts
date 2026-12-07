import { describe, expect, it } from 'vitest'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { parseAutomationEventTrigger } from './automation-event-trigger-spec'
import { watchPrCreateFlags } from './automation-watch-pr'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { automationWaitLabel } from '../../shared/automations/automation-wait-label'

/** The name and triggers `automations watch-pr` saves, through the CLI's own flag rewrite and parser. */
function watchPr(flags: Record<string, string>): {
  name: string
  on: ReturnType<typeof parseAutomationEventTrigger>[]
} {
  const created = watchPrCreateFlags(new Map(Object.entries(flags)), 0, true)
  const name = created.get('name')
  const on = created.get('on')
  if (typeof name !== 'string' || typeof on !== 'string') {
    throw new Error('watch-pr saves a name and triggers')
  }
  return { name, on: on.split(REPEATED_FLAG_SEPARATOR).map(parseAutomationEventTrigger) }
}

describe('automationWaitLabel', () => {
  it('words a PR watch at its default name by the PR it watches, keeping the stored name', () => {
    const watch = watchPr({ pr: 'https://github.com/stablyai/orca/pull/48061' })
    expect(watch.name).toBe('PR stablyai/orca#48061')
    expect(automationWaitLabel(watch, englishTranslate)).toBe('Watching PR #48061')
    expect(automationWaitLabel(watch, englishTranslate, 'activity')).toBe('on PR #48061')
    const cased = watchPr({ pr: 'https://github.com/StablyAI/Orca/pull/7' })
    expect(automationWaitLabel(cased, englishTranslate)).toBe('Watching PR #7')
  })

  it('keeps a name the watch was given, and any other automation or bare name as stored', () => {
    expect(
      automationWaitLabel(
        watchPr({ pr: 'stablyai/orca#1', name: 'Light recheck' }),
        englishTranslate
      )
    ).toBe('Light recheck')
    expect(
      automationWaitLabel(
        { name: 'PR stablyai/orca#1', on: [parseAutomationEventTrigger('slack.mentioned')] },
        englishTranslate
      )
    ).toBe('PR stablyai/orca#1')
    expect(automationWaitLabel({ name: 'PR stablyai/orca#1' }, englishTranslate)).toBe(
      'PR stablyai/orca#1'
    )
  })
})
