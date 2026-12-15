import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { runsPageSchema } from './automation-reply-schema'
import {
  automationRunErrorText,
  automationRunStatusLabel,
  runMatchesOutcome
} from './automation-run-presentation'
import { automationRunWaitText } from './automation-run-wait-text'
import { savedRun } from './automation-run-fixture'
import { automationRunFailure } from '../../../src/shared/automations/history/automation-run-failure-copy'
import type { Translate } from '../i18n/mobile-i18n'

const t: Translate = (_key, fallback) => fallback

describe('automation runs waiting for input on mobile', () => {
  it('reads a waiting run, lists it as active, and says what it waits on', () => {
    const [run] = runsPageSchema.parse({
      runs: [
        {
          ...savedRun('waiting'),
          status: 'waiting_for_input',
          sessionKind: 'chat',
          chatSessionId: 'session-1',
          waitingForInput: { kind: 'question', since: 1, detail: 'Which branch?' }
        }
      ]
    }).runs
    expect(automationRunStatusLabel(run.status, t)).toBe('Needs your input')
    expect(runMatchesOutcome(run, 'active')).toBe(true)
    expect(automationRunWaitText(run, t)).toContain('Which branch?')
  })

  it('keeps runs whose status or wait this build cannot read', () => {
    const runs = runsPageSchema.parse({
      runs: [
        { ...savedRun('future'), status: 'some_future_status' },
        { ...savedRun('odd-wait'), status: 'waiting_for_input', waitingForInput: { kind: 1 } }
      ]
    }).runs
    expect(runs.map((run) => run.id)).toEqual(['future', 'odd-wait'])
    expect(automationRunStatusLabel('some_future_status', t)).toBe('Unknown result')
    expect(runs[1].waitingForInput).toBeNull()
    expect(automationRunWaitText(runs[1], t)).toBe('The agent is waiting for your input.')
  })
})

// Echoes the key and params, so a test sees which copy was chosen.
const keyT: Translate = (key, _fallback, options) => `${key} ${JSON.stringify(options ?? {})}`
const STORED = 'stored English from the host'

describe('automationRunErrorText', () => {
  it("shows the offline bridge copy with the run's distro", () => {
    expect(
      automationRunErrorText(
        { error: STORED, errorCode: 'wslBridgeOffline', errorParams: { distro: 'Ubuntu' } },
        keyT
      )
    ).toBe('automations.runFailures.wslBridgeOffline {"distro":"Ubuntu"}')
  })

  it('keeps the stored English when the distro param is unusable', () => {
    expect(
      automationRunErrorText(
        { error: STORED, errorCode: 'wslBridgeOffline', errorParams: {} },
        keyT
      )
    ).toBe(STORED)
  })

  it('keeps the stored English for a code this app does not know (a newer host)', () => {
    expect(
      automationRunErrorText(
        { error: STORED, errorCode: 'someFutureCode', errorParams: { distro: 'Ubuntu' } },
        keyT
      )
    ).toBe(STORED)
  })

  it('words outcomes that name the agent in the phone language', () => {
    const catalog: unknown = JSON.parse(
      readFileSync(new URL('../i18n/locales/zh-Hant.json', import.meta.url), 'utf8')
    )
    const zhHant: Translate = (key, fallback, options) => {
      const value = key
        .split('.')
        .reduce<unknown>((node, part) => Reflect.get(Object(node), part), catalog)
      return (typeof value === 'string' ? value : fallback).replace(
        /\{\{(\w+)\}\}/g,
        (_, name: string) => String(options?.[name])
      )
    }
    const agent = 'Claude'
    expect(
      automationRunErrorText(automationRunFailure('agentStoppedReporting', { agent }), zhHant)
    ).toBe('Claude 已停止回報此次執行的結果。請先開啟聊天，再重新執行。')
    expect(
      automationRunErrorText(
        automationRunFailure('agentCommandMissing', { missingCommandLine: 'pi' }),
        zhHant
      )
    ).toBe('自動化代理程式未啟動；此主機無法執行其命令（pi）。')
    const stored = automationRunFailure('agentDidNotComplete', { agent }).error
    expect(
      automationRunErrorText(
        { error: stored, errorCode: 'agentDidNotComplete', errorParams: {} },
        zhHant
      )
    ).toBe(stored)
  })
})
