import { expect, it } from 'vitest'
import { evaluateAgentStateRules } from './agent-state-rules-engine'

const RULE = '─'.repeat(40)
const HINT = '? for shortcuts                         auto · Gemini 4 Argon · medium'
const BUSY_HINT = 'esc to cancel                           auto · Gemini 4 Argon · medium'
const BG_HINT = '? for shortcuts               Gemini 3.8 Flash · low · 6 task(s) · /tasks'
const BG_BUSY_HINT = 'esc to cancel                 Gemini 3.8 Flash · low · 6 task(s) · /tasks'
const PLAN_DRAFT = '> Plan mode: research & plan only (shift+tab to cycle)'
const WRAPPED_TIP = ['└ Tip: Use /context', 'to see what files', 'are in the', 'conversation.']
const DECORATED_FOOTER = ['📁 orca · main', '────────────', '42% context']
const TASKS = [
  '● [14:46:49] sleep 300 running',
  '● [14:47:10] sleep 240 running',
  '● [14:47:30] sleep 180 running',
  '● [14:47:50] sleep 120 running',
  '● [14:48:13] sleep 40 running',
  '● [14:48:30] sleep 20 running',
  '● [14:48:45] sleep 10 running'
]

const verdict = (lines: readonly string[]) =>
  evaluateAgentStateRules('antigravity', { readScreenLines: () => lines })

const STACKED_IDLE = {
  ruleId: 'composer_ready_stacked_status_line',
  state: 'idle',
  strength: 'strong',
  requiresQuiet: true
}
const CUSTOM_IDLE = {
  ruleId: 'composer_ready_custom_status_line',
  state: 'idle',
  strength: 'strong',
  requiresQuiet: true
}
const STACKED_BG_IDLE = {
  ruleId: 'composer_ready_background_tasks_stacked_status_line',
  state: 'idle',
  strength: 'strong',
  requiresQuiet: true
}
const INVALID_FOOTER_HOLD = { ruleId: 'stacked_invalid_footer', state: 'hold' }
const NEWER_COMPOSER_HOLD = { ruleId: 'stacked_newer_composer_below_hint', state: 'hold' }
const HOLD = { ruleId: 'composer_not_shown', state: 'hold' }

it('reads an idle agy composer with 1 to 3 stacked custom status rows and holds non-idle layouts', () => {
  expect(
    verdict([
      '⣷ build status saved',
      RULE,
      '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
      RULE,
      HINT,
      '📁 orca · main'
    ])
  ).toEqual(STACKED_IDLE)
  expect(
    verdict([RULE, '>', RULE, HINT, 'Context [────░░] 67%', 'Press F1 for shortcuts'])
  ).toEqual(STACKED_IDLE)
  expect(
    verdict([
      RULE,
      '>',
      RULE,
      HINT,
      'Esc to cancel the CI job · 42%',
      '? for shortcuts · F1 for build logs'
    ])
  ).toEqual(STACKED_IDLE)
  expect(verdict([RULE, '>', RULE, HINT, ...DECORATED_FOOTER])).toEqual(STACKED_IDLE)
  expect(
    verdict(['⣷  Running command...', '└ build completed', 'ok', RULE, '>', RULE, '📁 orca · main'])
  ).toEqual(CUSTOM_IDLE)
  expect(verdict([HINT, RULE, '>', RULE, '📁 orca · main'])).toEqual(CUSTOM_IDLE)

  expect(verdict([RULE, PLAN_DRAFT, RULE, '? for shortcuts', 'repo · main'])).toEqual(HOLD)
  expect(verdict([RULE, PLAN_DRAFT, RULE, '? for shortcuts        · low', 'repo · main'])).toEqual(
    HOLD
  )
  expect(verdict([RULE, '>', RULE, HINT, RULE, PLAN_DRAFT, RULE])).toEqual(NEWER_COMPOSER_HOLD)
  expect(verdict([RULE, '>', RULE, HINT, '>', 'esc to cancel', 'repo · main'])).toEqual(
    INVALID_FOOTER_HOLD
  )
  expect(verdict([RULE, '>', RULE, HINT, '? for shortcuts'])).toEqual(INVALID_FOOTER_HOLD)
  expect(verdict([RULE, '>', RULE, HINT, BUSY_HINT])).toEqual(INVALID_FOOTER_HOLD)
  expect(verdict([RULE, '>', RULE, HINT, HINT])).toEqual(INVALID_FOOTER_HOLD)
  expect(
    verdict([
      '⣯  Running command...',
      ...WRAPPED_TIP,
      RULE,
      '>',
      RULE,
      BUSY_HINT,
      'row 1',
      'row 2',
      'row 3'
    ])
  ).toEqual(HOLD)
  expect(verdict([RULE, '>', RULE, BUSY_HINT, '📁 orca · main'])).toEqual(HOLD)
  expect(
    verdict([
      RULE,
      '> dark mode: fix the toggle',
      RULE,
      'auto · Gemini 4 Argon · medium',
      '📁 orca'
    ])
  ).toEqual(HOLD)
  expect(
    verdict([RULE, '>', RULE, 'Switch Model', '> Gemini 4 Argon', HINT, '📁 orca · main'])
  ).toEqual(HOLD)
  expect(verdict([RULE, '>', RULE, HINT, 'row 1', 'row 2', 'row 3', 'row 4'])).toEqual(HOLD)
})

it('reads an idle agy composer with 1 to 6 running background tasks and stacked custom status rows', () => {
  expect(
    verdict([
      '⣷ build status saved',
      RULE,
      '>',
      RULE,
      TASKS[0],
      RULE,
      BG_HINT,
      'Esc to cancel the CI job · 42%',
      '? for shortcuts · F1 for build logs'
    ])
  ).toEqual(STACKED_BG_IDLE)
  expect(
    verdict([
      '⣷ build status saved',
      RULE,
      '>',
      RULE,
      ...TASKS.slice(0, 6),
      RULE,
      BG_HINT,
      'Esc to cancel the CI job · 42%',
      '? for shortcuts · F1 for build logs'
    ])
  ).toEqual(STACKED_BG_IDLE)
  expect(
    verdict(['⣷ build status saved', RULE, '>', RULE, TASKS[0], RULE, BG_HINT, ...DECORATED_FOOTER])
  ).toEqual(STACKED_BG_IDLE)
  expect(
    verdict([
      '⣷ build status saved',
      RULE,
      '>',
      RULE,
      ...TASKS.slice(0, 6),
      RULE,
      BG_HINT,
      'row 1',
      'row 2',
      'row 3'
    ])
  ).toEqual(STACKED_BG_IDLE)

  expect(verdict([RULE, '>', RULE, ...TASKS, RULE, BG_HINT, '📁 orca · main'])).toEqual(HOLD)
  expect(verdict([RULE, '>', RULE, TASKS[0], RULE, BG_HINT, RULE, PLAN_DRAFT, RULE])).toEqual(
    NEWER_COMPOSER_HOLD
  )
  expect(
    verdict([RULE, '>', RULE, TASKS[0], RULE, BG_HINT, '>', 'esc to cancel', 'repo · main'])
  ).toEqual(INVALID_FOOTER_HOLD)
  expect(verdict([RULE, '>', RULE, TASKS[0], RULE, BG_HINT, '? for shortcuts'])).toEqual(
    INVALID_FOOTER_HOLD
  )
  expect(verdict([RULE, '>', RULE, TASKS[0], RULE, BG_HINT, BG_BUSY_HINT])).toEqual(
    INVALID_FOOTER_HOLD
  )
  expect(verdict([RULE, '>', RULE, TASKS[0], RULE, BG_HINT, BG_HINT])).toEqual(INVALID_FOOTER_HOLD)
  expect(
    verdict([
      '⣯  Running command...',
      RULE,
      '>',
      RULE,
      ...TASKS.slice(0, 6),
      RULE,
      '📁 orca · main'
    ])
  ).toEqual(HOLD)
  expect(
    verdict([
      '⣯  Running command...',
      ...WRAPPED_TIP,
      RULE,
      '>',
      RULE,
      ...TASKS.slice(0, 6),
      RULE,
      BG_BUSY_HINT,
      'row 1',
      'row 2',
      'row 3'
    ])
  ).toEqual(HOLD)
  expect(verdict([RULE, '>', RULE, TASKS[0], RULE, BG_BUSY_HINT, '📁 orca · main'])).toEqual(HOLD)
})
