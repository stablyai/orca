import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { PUBLISH_WAIT_CODES, WAIT_REASONS } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { cloudBotPublishWaitCopy, cloudBotWaitCopy } from './cloud-bot-wait-copy'

// The default text with {{vars}} filled, as the English catalog would read.
const t = ((_key: string, fallback: string, vars?: Record<string, unknown>) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) =>
    String(vars?.[name] ?? '')
  )) as unknown as Translate

// Wording a person reads: no wire codes, no internal component names.
const plain = (text: string | null) => {
  expect(text).toBeTruthy()
  expect(text).not.toMatch(/_|\b(connector|Sandbox Control|broker|wire|admission|publication)\b/i)
}

describe('cloud bot wait copy', () => {
  it('words every wait reason the connector writes, plainly', () => {
    for (const reason of WAIT_REASONS) {
      plain(cloudBotWaitCopy(reason, t))
    }
  })

  it('words every publish_<code> the connector names, and any other code generally', () => {
    const general = cloudBotPublishWaitCopy('something_sandbox_control_said', t)
    plain(general)
    for (const code of PUBLISH_WAIT_CODES) {
      const copy = cloudBotWaitCopy(`publish_${code}`, t)
      plain(copy)
      // Only a generic refusal (or a run or task the connector couldn't find) may read as the general case.
      if (!['refused', 'review_refused', 'unknown_run', 'unknown_task'].includes(code)) {
        expect(copy, code).not.toBe(general)
      }
    }
  })

  it('tells a person when Sandbox Control refuses a change only a person can publish', () => {
    const general = cloudBotPublishWaitCopy('something_sandbox_control_said', t)
    for (const code of [
      'workflow_change_needs_human',
      'lfs_change_needs_human',
      'lfs_check_failed'
    ]) {
      const copy = cloudBotWaitCopy(`publish_${code}`, t)
      plain(copy)
      expect(copy, code).toMatch(/needs a person to publish it/)
      expect(copy).not.toBe(general)
    }
  })

  it('names the tasks a run waits on, one or several', () => {
    expect(cloudBotWaitCopy('task:api', t)).toBe('Waiting for task api')
    expect(cloudBotWaitCopy('task:api,ui', t)).toBe('Waiting for tasks api, ui')
  })
})
