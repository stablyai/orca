import { describe, expect, it } from 'vitest'
import {
  AGENT_START_GRACE_MS,
  isTurnDoneSince,
  judgeIdleAgentTurn
} from './agent-turn-idle-verdict'

const SENT_AT = 1_000_000

function judgeStatusFreePane(
  tail: string[],
  commands: readonly string[] = ['claude']
): ReturnType<typeof judgeIdleAgentTurn> {
  return judgeIdleAgentTurn(
    { rows: [], sentAt: SENT_AT, tail, readAgentCommands: () => commands },
    SENT_AT + AGENT_START_GRACE_MS
  )
}

describe('an idle pane whose agent never reported status', () => {
  it.each([
    // oh-my-zsh's update prompt read the "." of ". '<script>'", so zsh ran the 0600 script.
    'zsh: permission denied: /var/folders/_f/x/T/orca-launch-ee233a6e5ee6de6a.sh',
    'zsh: permission denied: /Users/me/tmp dir/orca-launch-ee233a6e5ee6de6a.sh',
    'bash: line 1: /tmp/orca-launch-0123456789abcdef.sh: Permission denied',
    'dash: 1: /tmp/orca-launch-0123456789abcdef.sh: Permission denied'
  ])('fails when the shell refused the staged launch script: %s', (refusal) => {
    expect(
      judgeStatusFreePane([
        "[oh-my-zsh] Would you like to update? [Y/n] . '/tmp/orca-launch-0123456789abcdef.sh'",
        refusal,
        '➜  repo git:(main)'
      ])
    ).toEqual({ kind: 'failed', missingCommandLine: refusal })
  })

  it('still completes when a command inside the sourced launch script failed', () => {
    expect(
      judgeStatusFreePane([
        '/tmp/orca-launch-0123abcd.sh: line 2: cd: /gone: No such file or directory',
        '/tmp/orca-launch-0123abcd.sh:cd:2: no such file or directory: /gone',
        'cat: /Users/me/.claude/settings.json: Permission denied',
        '$'
      ])
    ).toEqual({ kind: 'completed', interrupted: false })
  })
})

describe('a pane whose localized POSIX shell refused the agent command', () => {
  it.each([
    'bash: claude: Kommando nicht gefunden.',
    'bash: claude: Kommando nicht gefunden',
    // bash 5.2 fr puts a no-break space before the colon; zh_TW uses a fullwidth colon.
    'bash: claude : commande introuvable',
    'bash: claude：指令找不到',
    'bash: claude: comando non trovato',
    'bash: claude: nie znaleziono polecenia',
    '-bash: claude: 未找到命令',
    'ksh: claude: not found'
  ])('fails on %s', (refusal) => {
    expect(judgeStatusFreePane(['$ claude "fix the build"', refusal, '$'])).toEqual({
      kind: 'failed',
      missingCommandLine: refusal
    })
  })

  it('still completes when the agent quoted a refusal above its own output', () => {
    expect(
      judgeStatusFreePane([
        'The CI runner printed:',
        'bash: claude: Kommando nicht gefunden',
        'so claude is not on that PATH.',
        '────────────────────',
        '>',
        '────────────────────'
      ])
    ).toEqual({ kind: 'completed', interrupted: false })
  })

  it('lets a fresh done report win over a refusal-shaped tail line', () => {
    expect(
      judgeIdleAgentTurn(
        {
          rows: [{ state: 'done', stateStartedAt: SENT_AT + 1 }],
          sentAt: SENT_AT,
          tail: ['bash: claude: Kommando nicht gefunden', '$'],
          readAgentCommands: () => ['claude']
        },
        SENT_AT + 1
      )
    ).toEqual({ kind: 'completed', interrupted: false })
  })
})

describe('a pane whose Windows shell refused the agent command', () => {
  const MISSING = 'orca-probe-missing-cmd-7f3a'

  it('fails on a zh-CN cmd.exe refusal', () => {
    const refusal = `'${MISSING}' 不是内部或外部命令，也不是可运行的程序`
    expect(
      judgeStatusFreePane(
        [`C:\\work>${MISSING}`, refusal, '或批处理文件。', 'C:\\work>'],
        [MISSING]
      )
    ).toEqual({ kind: 'failed', missingCommandLine: refusal })
  })

  it('ignores a refusal of another command that contains the agent name', () => {
    // A profile's missing `pip` before the prompt where `pi` launched.
    const refusal =
      '    + CategoryInfo          : ObjectNotFound: (pip:String) [], CommandNotFoundException'
    expect(judgeStatusFreePane([refusal, 'PS C:\\work>'], ['pi'])).toEqual({
      kind: 'completed',
      interrupted: false
    })
  })
})

describe('a turn whose agent left background shells running', () => {
  const judge = (row: Parameters<typeof judgeIdleAgentTurn>[0]['rows'][number]) =>
    judgeIdleAgentTurn(
      { rows: [row], sentAt: SENT_AT, tail: [], readAgentCommands: () => ['claude'] },
      SENT_AT + 1
    )
  const lead = { state: 'done' as const, stateStartedAt: SENT_AT + 1 }
  const held = {
    state: 'working' as const,
    workingMode: 'monitoring' as const,
    stateStartedAt: SENT_AT - 5,
    mainAgent: lead
  }

  it('completes once the lead is done and only background shells hold the row', () => {
    expect(judge(held)).toEqual({ kind: 'completed', interrupted: false })
    // A held row carries the lead's cancellation only on its outcome.
    expect(judge({ ...held, mainAgent: { ...lead, outcome: 'cancellation' } })).toEqual({
      kind: 'completed',
      interrupted: true
    })
  })

  it('waits while a wake-up is owed, mainAgent is absent, or the hold is an earlier turn', () => {
    expect(judge({ ...held, claudeTaskWakeupPending: 'notification' })).toEqual({ kind: 'wait' })
    expect(judge({ ...held, mainAgent: undefined })).toEqual({ kind: 'wait' })
    expect(judge({ ...held, mainAgent: { ...lead, stateStartedAt: SENT_AT - 1 } })).toEqual({
      kind: 'wait'
    })
    expect(judge({ ...held, workingMode: undefined })).toEqual({ kind: 'wait' })
    // A prior turn's background shell exiting after sentAt advances row.stateStartedAt but not mainAgent.
    expect(
      isTurnDoneSince(
        {
          state: 'done',
          stateStartedAt: SENT_AT + 5,
          mainAgent: { state: 'done', stateStartedAt: SENT_AT - 1 }
        },
        SENT_AT
      )
    ).toBe(false)
  })
})
