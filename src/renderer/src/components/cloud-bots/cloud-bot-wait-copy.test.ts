import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { PUBLISH_WAIT_CODES, WAIT_REASONS } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { cloudBotPublishWaitCopy, cloudBotWaitCopy } from './cloud-bot-wait-copy'

// The default text with {{vars}} filled, as the English catalog would read.
const t: Translate = (_key, fallback, vars) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => {
    const value: unknown = vars?.[name]
    return value === undefined || value === null ? '' : String(value)
  })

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

  it('words every publish_<code> the connector writes', () => {
    const general = cloudBotPublishWaitCopy('refused', t)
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

  it('never gives a needs-a-person or check-failed code the general wording', () => {
    const general = cloudBotPublishWaitCopy('refused', t)
    const blocking = PUBLISH_WAIT_CODES.filter((code) => /_needs_human$|_check_failed$/.test(code))
    expect(blocking).toEqual([
      'workflow_change_needs_human',
      'lfs_change_needs_human',
      'lfs_check_failed'
    ])
    for (const code of blocking) {
      const copy = cloudBotWaitCopy(`publish_${code}`, t)
      plain(copy)
      expect(copy, code).not.toBe(general)
      expect(copy, code).toMatch(/a person has to publish it\. The changes are saved\.$/)
    }
  })

  it('names the tasks a run waits on, one or several', () => {
    expect(cloudBotWaitCopy('task:api', t)).toBe('Waiting for task api')
    expect(cloudBotWaitCopy('task:api,ui', t)).toBe('Waiting for tasks api, ui')
  })
})
