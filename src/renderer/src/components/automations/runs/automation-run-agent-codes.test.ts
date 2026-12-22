import { afterEach, describe, expect, it } from 'vitest'
import { brandName } from '../../../../../shared/quibo/branding'
import { setRendererUiLanguage } from '@/i18n/i18n'
import {
  automationRunFailure,
  type AutomationAgentNamedFailureCode
} from '../../../../../shared/automations/history/automation-run-failure-copy'
import { automationRunErrorText } from './automation-run-error-copy'

// A name with replacement tokens proves substitution is one literal pass.
const agent = 'Codex $& {{agent}}'

// The exact English hosts stored before the codes; skip coalescing keys on it.
const SENT_ENGLISH: [AutomationAgentNamedFailureCode, string, string][] = [
  [
    'agentDidNotReceiveQueuedPrompt',
    `${agent} did not receive this queued prompt. Open the chat before running again.`,
    `${agent} 未收到這則排入佇列的提示詞。請先開啟聊天，再重新執行。`
  ],
  [
    'agentCouldNotConfirmPromptOpenChatRunningItAgain',
    `${agent} could not confirm this run's prompt. Open the chat before running it again.`,
    `${agent} 無法確認此次執行的提示詞。請先開啟聊天，再重新執行。`
  ],
  [
    'agentCouldNotConfirmPromptOpenChat',
    `${agent} could not confirm this run's prompt. Open the chat before running again.`,
    `${agent} 無法確認此次執行的提示詞。請先開啟聊天，再重新執行。`
  ],
  [
    'agentCouldNotConfirmPromptOpenRun',
    `${agent} could not confirm this run's prompt. Open the run before trying again.`,
    `${agent} 無法確認此次執行的提示詞。請先開啟此次執行，再重試。`
  ],
  [
    'agentInterruptedOpenChat',
    `${agent} was Interrupted. Open the chat or run the automation again.`,
    `${agent} 已中斷。請開啟聊天，或重新執行自動化。`
  ],
  [
    'agentDidNotComplete',
    `${agent} did not complete this run. Open the chat and try again.`,
    `${agent} 未完成此次執行。請開啟聊天後重試。`
  ],
  [
    'agentDidNotStartSlept',
    `${agent} did not start (the machine may have slept or startup timed out), so it never received this run's prompt. Run the automation again.`,
    `${agent} 未啟動（電腦可能已進入睡眠，或啟動逾時），因此從未收到此次執行的提示詞。請重新執行自動化。`
  ],
  [
    'agentResultNotRecorded',
    `Orca restarted before this run's result was recorded. Open ${agent}'s chat to see how it ended.`,
    `Quibo 在記錄此次執行的結果前已重新啟動。請開啟 ${agent} 的聊天，查看執行結果。`
  ],
  [
    'agentNoResultWithin6h',
    `${agent} did not report a result within 6 hours. Open the chat before running again.`,
    `${agent} 未在 6 小時內回報結果。請先開啟聊天，再重新執行。`
  ],
  [
    'agentUnconfirmedAfterRestart',
    `${agent} could not confirm this run after Orca restarted. Open its workspace before running again.`,
    `Quibo 重新啟動後，${agent} 無法確認此次執行。請先開啟其工作區，再重新執行。`
  ],
  [
    'agentStoppedReporting',
    `${agent} stopped reporting this run's result. Open the chat before running again.`,
    `${agent} 已停止回報此次執行的結果。請先開啟聊天，再重新執行。`
  ]
]

describe('automation run outcomes that name the agent', () => {
  afterEach(async () => {
    await setRendererUiLanguage('en')
  })

  it.each(SENT_ENGLISH)('%s keeps the English hosts already store', (code, english) => {
    expect(automationRunFailure(code, { agent })).toEqual({
      error: english,
      errorCode: code,
      errorParams: { agent }
    })
  })

  it.each(SENT_ENGLISH)('%s reads in the UI language', async (code, english, zhHant) => {
    const run = automationRunFailure(code, { agent })
    expect(automationRunErrorText(run)).toBe(brandName(english))
    await setRendererUiLanguage('zh-Hant')
    expect(automationRunErrorText(run)).toBe(zhHant)
  })

  it('keeps the missing command line in its English and translation', async () => {
    const missingCommandLine = 'claude --print'
    const run = automationRunFailure('agentCommandMissing', { missingCommandLine })
    expect(run.error).toBe(
      `Automation agent did not start; this host could not run its command (${missingCommandLine}).`
    )
    await setRendererUiLanguage('zh-Hant')
    expect(automationRunErrorText(run)).toBe(
      `自動化代理程式未啟動；此主機無法執行其命令（${missingCommandLine}）。`
    )
  })

  it('shows the stored English when the host sent no code or an unusable param', async () => {
    await setRendererUiLanguage('zh-Hant')
    const stored = `${agent} did not complete this run. Open the chat and try again.`
    expect(automationRunErrorText({ error: stored })).toBe(stored)
    expect(
      automationRunErrorText({ error: stored, errorCode: 'agentDidNotComplete', errorParams: {} })
    ).toBe(stored)
    expect(
      automationRunErrorText({
        error: stored,
        errorCode: 'agentDidNotComplete',
        errorParams: { agent: 7 }
      })
    ).toBe(stored)
  })
})
