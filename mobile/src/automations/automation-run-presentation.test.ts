import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { automationRunFailure } from '../../../src/shared/automations/history/automation-run-failure-copy'
import { automationRunErrorText } from './automation-run-presentation'
import { automationRunPrecheckSkipText } from './automation-run-precheck-text'
import type { Translate } from '../i18n/mobile-i18n'

// Echoes the key and params, so a test sees which copy was chosen.
const t: Translate = (key, _fallback, options) => `${key} ${JSON.stringify(options ?? {})}`
const STORED = 'stored English from the host'

describe('automationRunErrorText', () => {
  it("shows the offline bridge copy with the run's distro", () => {
    expect(
      automationRunErrorText(
        { error: STORED, errorCode: 'wslBridgeOffline', errorParams: { distro: 'Ubuntu' } },
        t
      )
    ).toBe('automations.runFailures.wslBridgeOffline {"distro":"Ubuntu"}')
  })

  it('keeps the stored English when the distro param is unusable', () => {
    expect(
      automationRunErrorText({ error: STORED, errorCode: 'wslBridgeOffline', errorParams: {} }, t)
    ).toBe(STORED)
  })

  it('keeps the stored English for a code this app does not know (a newer host)', () => {
    expect(
      automationRunErrorText(
        { error: STORED, errorCode: 'someFutureCode', errorParams: { distro: 'Ubuntu' } },
        t
      )
    ).toBe(STORED)
  })

  it('says what an uncoded blocked run is waiting for instead of its detector id', () => {
    for (const reason of ['agent-trust-workspace', 'codex-trust-workspace']) {
      expect(automationRunErrorText({ error: `Automation agent is blocked: ${reason}.` }, t)).toBe(
        'automations.runFailures.blocked.trustWorkspace {}'
      )
    }
    expect(automationRunErrorText({ error: STORED }, t)).toBe(STORED)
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

describe('automationRunPrecheckSkipText', () => {
  const precheck = (stderr: string, exitCode?: number | null) => ({
    status: 'skipped_precheck',
    precheckResult: { stdout: '', stderr, command: 'check', exitCode }
  })

  it('adds nothing to an ordinary skip with empty stderr', () => {
    expect(automationRunPrecheckSkipText(precheck('', 1), t)).toBeNull()
  })

  it("shows the exit code and stderr's last line", () => {
    expect(automationRunPrecheckSkipText(precheck('first\nValueError: bad\n', 1), t)).toBe(
      'automations.runFailures.precheckExitLine {"exitCode":1,"line":"ValueError: bad"}'
    )
  })

  it('shows only the line when an older host sent no exit code', () => {
    expect(automationRunPrecheckSkipText(precheck('boom'), t)).toBe('boom')
  })
})
