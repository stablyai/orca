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
    'zsh: permission denied: /var/folders/_f/x/T/topo-launch-ee233a6e5ee6de6a.sh',
    'zsh: permission denied: /Users/me/tmp dir/topo-launch-ee233a6e5ee6de6a.sh',
    'bash: line 1: /tmp/topo-launch-0123456789abcdef.sh: Permission denied',
    'dash: 1: /tmp/topo-launch-0123456789abcdef.sh: Permission denied'
  ])('fails when the shell refused the staged launch script: %s', (refusal) => {
    expect(
      judgeStatusFreePane([
        "[oh-my-zsh] Would you like to update? [Y/n] . '/tmp/topo-launch-0123456789abcdef.sh'",
        refusal,
        '➜  repo git:(main)'
      ])
    ).toEqual({ kind: 'failed', missingCommandLine: refusal })
  })

  it('still completes when a command inside the sourced launch script failed', () => {
    expect(
      judgeStatusFreePane([
        '/tmp/topo-launch-0123abcd.sh: line 2: cd: /gone: No such file or directory',
        '/tmp/topo-launch-0123abcd.sh:cd:2: no such file or directory: /gone',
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

  it.each([
    'bash: rg: Kommando nicht gefunden',
    'bash: /home/u/.claude/env: Datei oder Verzeichnis nicht gefunden',
    'bash: cd: claude: Datei oder Verzeichnis nicht gefunden',
    'bash: line 1: claude: Kommando nicht gefunden',
    '│ bash: claude: Kommando nicht gefunden │',
    "bash: syntax error near unexpected token `)'"
  ])('still completes on %s', (line) => {
    expect(judgeStatusFreePane([line, '$'])).toEqual({ kind: 'completed', interrupted: false })
  })

  it('fails when a two-line prompt follows the refusal', () => {
    const refusal = 'bash: claude: Kommando nicht gefunden'
    expect(judgeStatusFreePane(['$ claude "fix the build"', refusal, 'repo on main', '❯'])).toEqual(
      { kind: 'failed', missingCommandLine: refusal }
    )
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

describe('a pane whose localized fish refused the agent command', () => {
  it.each([
    // Default handler: zh_CN 4.1 (ASCII colon), zh_CN 4.2+, zh_TW 4.2+, ja 4.6+.
    'fish: 未知的命令:claude',
    'fish: 未知的命令：claude',
    'fish：未知命令：claude',
    'fish: 不明なコマンド: claude',
    // No-handler form; stock de and pt_BR print the English handler line.
    'fish: Befehl nicht gefunden: claude',
    'fish: Comando desconhecido: claude'
  ])('fails on %s', (refusal) => {
    expect(judgeStatusFreePane(['$ claude "fix the build"', refusal, '$'])).toEqual({
      kind: 'failed',
      missingCommandLine: refusal
    })
  })

  it('fails when fish printed a backtrace for a staged launch', () => {
    const refusal = 'fish：未知命令：claude'
    expect(
      judgeStatusFreePane([
        "eval (string collect < '/tmp/topo-launch-0123456789abcdef.sh')",
        refusal,
        'fish：',
        "claude 'fix the build",
        '^~~~~^',
        'repo on main',
        '❯'
      ])
    ).toEqual({ kind: 'failed', missingCommandLine: refusal })
  })

  it.each(['fish: 未知的命令：rg', 'fish: 未知的命令：claude-work', 'fish: x: foo claude'])(
    'still completes on %s',
    (line) => {
      expect(judgeStatusFreePane([line, '$'])).toEqual({ kind: 'completed', interrupted: false })
    }
  )

  it.each([
    [
      'The CI runner printed:',
      'fish: 未知的命令：claude',
      'so claude is not on that PATH.',
      '──',
      '>',
      '──'
    ],
    ['fish: 未知的命令：claude', 'fish:', 'claude example', 'Fixed the PATH.', 'Tests pass.', '$']
  ])('still completes when the agent quoted a refusal above its own output', (...tail) => {
    expect(judgeStatusFreePane(tail)).toEqual({ kind: 'completed', interrupted: false })
  })
})

describe('a pane whose Windows shell refused the agent command', () => {
  const MISSING = 'topo-probe-missing-cmd-7f3a'

  it('fails on a zh-CN cmd.exe refusal', () => {
    const refusal = `'${MISSING}' 不是内部或外部命令，也不是可运行的程序`
    expect(
      judgeStatusFreePane(
        [`C:\\work>${MISSING}`, refusal, '或批处理文件。', 'C:\\work>'],
        [MISSING]
      )
    ).toEqual({ kind: 'failed', missingCommandLine: refusal })
  })

  it('fails on a zh-CN Windows PowerShell 5.1 refusal', () => {
    const category = `    + CategoryInfo          : ObjectNotFound: (${MISSING}:String) [], CommandNotFoundException`
    expect(
      judgeStatusFreePane(
        [
          `PS C:\\work> ${MISSING}`,
          // A 120-column pane's tail: the localized message row sits above the six-line reach.
          `${MISSING} : 无法将“${MISSING}”项识别为 cmdlet、函数、脚本文件或可运行程序的名称。请检查名称的拼写，如果包括路径，请确保路径正确，然后再试`,
          '一次。',
          '所在位置 行:1 字符: 15',
          `+ ${MISSING}`,
          '+                        ~~~~~~~~~~~~~~~~~~~~~~~~~~~',
          category,
          '    + FullyQualifiedErrorId : CommandNotFoundException',
          'PS C:\\work>'
        ],
        [MISSING]
      )
    ).toEqual({ kind: 'failed', missingCommandLine: category.trim() })
  })

  it('fails on a PowerShell 7 ConciseView refusal', () => {
    const refusal =
      "claude: The term 'claude' is not recognized as a name of a cmdlet, function, script file, or executable program."
    expect(
      judgeStatusFreePane([
        'PS C:\\work> claude',
        refusal,
        'Check the spelling of the name, or if a path was included, verify that the path is correct and try again.',
        'PS C:\\work>'
      ])
    ).toEqual({ kind: 'failed', missingCommandLine: refusal })
  })

  it('fails on a CategoryInfo row that an 80-column pane wrapped', () => {
    const category = '+ CategoryInfo          : ObjectNotFound: (claude:String) [], CommandNotFoun'
    expect(
      judgeStatusFreePane([
        '+ claude',
        '+ ~~~~~~',
        `    ${category}`,
        '   dException',
        '    + FullyQualifiedErrorId : CommandNotFoundException',
        'PS C:\\work>'
      ])
    ).toEqual({ kind: 'failed', missingCommandLine: category })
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

  it('still completes when a profile cmdlet found no process named like the agent', () => {
    const notFound =
      '    + CategoryInfo          : ObjectNotFound: (claude:String) [Get-Process], ProcessCommandException'
    expect(
      judgeStatusFreePane([
        notFound,
        '    + FullyQualifiedErrorId : NoProcessFoundForGivenName,Microsoft.PowerShell.Commands.GetProcessCommand',
        'PS C:\\work>'
      ])
    ).toEqual({ kind: 'completed', interrupted: false })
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
