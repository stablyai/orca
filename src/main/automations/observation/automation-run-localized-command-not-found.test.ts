import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { judgeIdleRun, type AutomationRunAgentEvidence } from './automation-run-agent-evidence'

const SENT_AT = 1_000_000
const AFTER_GRACE = SENT_AT + 3 * 60_000

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the idle verdict reads only these fields.
const run = { id: 'run-1', terminalPaneKey: 'pane-1', dispatchedAt: SENT_AT } as AutomationRun

// A pane with no agent status: the agent never started.
const evidence: AutomationRunAgentEvidence = {
  getAgentStatusRowsForPane: () => [],
  getAcceptedReply: () => undefined,
  subscribeStatusChanges: () => () => {},
  agentCommandsForRun: () => ['claude']
}

const judge = (refusal: string) =>
  judgeIdleRun(
    evidence,
    run,
    ['me@box:~/repo$ claude "Summarize open issues"', refusal, 'me@box:~/repo$'],
    SENT_AT,
    AFTER_GRACE
  )

// bash prints `bash: <name>: <msgstr>` from its own catalogs: 5.2 translates "%s: command not found",
// 5.3 translates "command not found" and joins it with "%s: %s" (fuzzy 5.3 entries fall back to English).
const LOCALIZED_REFUSALS: [string, string][] = [
  ['de, bash 5.2', 'bash: claude: Kommando nicht gefunden.'],
  ['de, bash 5.3', 'bash: claude: Kommando nicht gefunden'],
  ['fr, bash 5.2', 'bash: claude : commande introuvable'],
  ['fr, bash 5.3', 'bash: claude: commande introuvable'],
  ['es', 'bash: claude: orden no encontrada'],
  ['ja, bash 5.2', 'bash: claude: コマンドが見つかりません'],
  ['zh_CN', 'bash: claude: 未找到命令'],
  ['zh_TW, bash 5.2', 'bash: claude：指令找不到'],
  ['ru, bash 5.2', 'bash: claude: команда не найдена'],
  ['ko, bash 5.2', 'bash: claude: 명령어를 찾을 수 없음'],
  ['ko, bash 5.3', 'bash: claude: 명령을 찾을 수 없음'],
  ['pt and pt_BR', 'bash: claude: comando não encontrado'],
  ['tr, bash 5.2', 'bash: claude: komut yok']
]

describe('a run whose localized bash refused the agent command', () => {
  it.each(LOCALIZED_REFUSALS)('fails as agentCommandMissing (%s)', (_locale, refusal) => {
    expect(judge(refusal)).toMatchObject({ kind: 'failed', errorCode: 'agentCommandMissing' })
  })

  it('still fails on the English refusal', () => {
    expect(judge('bash: claude: command not found')).toMatchObject({
      kind: 'failed',
      errorCode: 'agentCommandMissing'
    })
  })

  it("completes when the localized refusal names another command, not the agent's", () => {
    expect(judge('bash: rg: Kommando nicht gefunden.')).toEqual({ kind: 'completed' })
    expect(judge('bash: rg: 未找到命令')).toEqual({ kind: 'completed' })
  })

  it('completes when only an rc-file path in the refusal line holds the agent name', () => {
    expect(judge('bash: /home/claude/.bashrc: Zeile 1: rg: Kommando nicht gefunden.')).toEqual({
      kind: 'completed'
    })
  })

  it('judges a long colonless output line without rescanning it', () => {
    // An agent's last output line (e.g. a base64 blob) reaches the matcher whole; unanchored, this took seconds.
    const started = performance.now()
    expect(judge('x'.repeat(80_000))).toEqual({ kind: 'completed' })
    expect(performance.now() - started).toBeLessThan(300)
  })

  it('fails when an rc file refuses the agent command itself', () => {
    expect(
      judge('bash: /home/me/.bashrc: Zeile 1: claude: Kommando nicht gefunden.')
    ).toMatchObject({ kind: 'failed', errorCode: 'agentCommandMissing' })
  })
})
