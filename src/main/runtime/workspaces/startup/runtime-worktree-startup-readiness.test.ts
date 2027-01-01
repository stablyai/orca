import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createDraftPasteReadyScanner } from '#shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import {
  waitForWorktreeStartupDraft,
  waitForWorktreeStartupFollowup,
  type WorktreeStartupReadinessHost
} from './runtime-worktree-startup-readiness'
import {
  decideCustomCliForegroundCommand,
  isShellScriptWrapperCommandLine,
  resolveCustomCliPromptScriptTarget,
  readCustomCliPromptForegroundEvidence,
  withDeadlineBudget,
  writeCustomCliPromptOnHost
} from './custom-cli-prompt-readiness'
import { PtyLifecycleGenerations } from '../../terminal/lifecycle/pty-lifecycle-generations'
import { StartupPromptsPart } from './startup-prompts-part'
import { expandHomePrefix } from '#shared/shell/command-resolution/node-cli-command-resolution'

const fixture = (name: string): string =>
  readFileSync(join(__dirname, '../../__fixtures__', `${name}.txt`), 'utf8')

afterEach(() => {
  vi.useRealTimers()
})

it('holds the prompt when the foreground cannot be read, even with child processes', async () => {
  vi.useFakeTimers()
  const ready = waitForWorktreeStartupFollowup(
    {
      getPtyId: () => 'pty-1',
      getForegroundProcess: async () => null,
      hasChildProcesses: async () => true,
      subscribeToData: () => () => {},
      readRecentOutput: () => undefined,
      write: () => {}
    },
    'terminal-1',
    'claude'
  )
  await vi.runAllTimersAsync()

  expect(await ready).toBeNull()
})

it('holds a Freehand launch through the trust window and pastes only once the composer renders', async () => {
  vi.useFakeTimers()
  const trust = fixture('freehand-trust-dialog')
  const afterTrust = fixture('freehand-post-trust-composer-ready')
  expect(createDraftPasteReadyScanner('freehand-composer-prompt').observe(trust)).toEqual({
    ready: false,
    armQuietTimer: false
  })
  // Shells also turn on bracketed paste: without alt-screen, even a matching composer row stays unready.
  expect(
    createDraftPasteReadyScanner('freehand-composer-prompt').observe(
      '\x1b[?2004h\r\n\x1b[1m› \x1b[0mAsk anything\r\n'
    )
  ).toEqual({
    ready: false,
    armQuietTimer: false
  })

  let emit: (data: string) => void = () => {}
  const host: WorktreeStartupReadinessHost = {
    getPtyId: () => 'pty-1',
    getForegroundProcess: async () => 'python3.12',
    subscribeToData: (_ptyId, listener) => {
      emit = listener
      return () => {}
    },
    readRecentOutput: () => trust,
    write: () => {}
  }
  let outcome: string | null | undefined
  const ready = waitForWorktreeStartupDraft(host, 'terminal-1', 'freehand', {
    timeoutMs: 20_000
  }).then((value) => {
    outcome = value
  })
  await vi.advanceTimersByTimeAsync(5000)
  expect(outcome).toBeUndefined()

  emit(afterTrust.slice(afterTrust.indexOf('\x1b[?1049h')))
  await vi.advanceTimersByTimeAsync(0)
  expect(outcome).toBe('pty-1')
  await ready
})

it('never settles a Freehand prompt on trust output even past the readiness deadline', async () => {
  vi.useFakeTimers()
  let outcome: string | null | undefined = 'pending'
  const ready = waitForWorktreeStartupDraft(
    {
      getPtyId: () => 'pty-1',
      getForegroundProcess: async () => 'python3.12',
      subscribeToData: () => () => {},
      readRecentOutput: () => fixture('freehand-trust-dialog'),
      write: () => {}
    },
    'terminal-1',
    'freehand',
    { timeoutMs: 20_000 }
  ).then((value) => {
    outcome = value
  })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(outcome).toBeNull()
  await ready
})

it('requires argv script proof for shell-named foreground and rejects idle shells with background children', async () => {
  const base = {
    shellInFrontByPaint: false,
    attributedPaint: false,
    expectedScript: '/opt/bin/my-wrapper'
  }
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      shellInFrontByPaint: true,
      foreground: 'zsh',
      shellConfirmedForeground: false,
      foregroundCommandLines: ['zsh /opt/bin/my-wrapper']
    })
  ).toBe(false)
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      attributedPaint: true,
      foreground: null,
      shellConfirmedForeground: null
    })
  ).toBe(true)

  // Idle Linux shell with a background child: child evidence exists, but no preset script in argv.
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'bash',
      shellConfirmedForeground: false,
      foregroundCommandLines: ['bash']
    })
  ).toBe(false)
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'zsh',
      shellConfirmedForeground: false,
      foregroundCommandLines: ['zsh -i']
    })
  ).toBe(false)
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'bash',
      shellConfirmedForeground: false,
      foregroundCommandLines: []
    })
  ).toBe(false)
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'bash',
      shellConfirmedForeground: false
    })
  ).toBe(false)

  // Script wrapper running the preset script (even with background children present).
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'bash',
      shellConfirmedForeground: false,
      foregroundCommandLines: ['bash /opt/bin/my-wrapper --fixed']
    })
  ).toBe(true)
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'bash',
      shellConfirmedForeground: false,
      foregroundCommandLines: ['/usr/bin/bash /opt/bin/my-wrapper']
    })
  ).toBe(true)
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'bash',
      shellConfirmedForeground: false,
      foregroundCommandLines: ['bash /opt/bin/other-script']
    })
  ).toBe(false)

  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'node',
      shellConfirmedForeground: false
    })
  ).toBe(true)
  expect(
    decideCustomCliForegroundCommand({
      ...base,
      foreground: 'node',
      shellConfirmedForeground: true
    })
  ).toBe(false)

  const spaceCmd = '/opt/bin/my agent.sh'
  const matchLine = (line: string, cmd = spaceCmd) =>
    decideCustomCliForegroundCommand({
      ...base,
      expectedScript: cmd,
      foreground: 'bash',
      shellConfirmedForeground: false,
      foregroundCommandLines: [line]
    })
  expect(matchLine('bash /opt/bin/my agent.sh')).toBe(true)
  expect(matchLine('bash /opt/bin/my agent.sh --flag')).toBe(true)
  expect(matchLine("bash '/opt/bin/my agent.sh' --flag")).toBe(true)
  expect(matchLine('bash /usr/local/bin/my-wrapper --flag', 'my-wrapper')).toBe(true)
  expect(matchLine('bash --rcfile /opt/bin/my-wrapper -i', '/opt/bin/my-wrapper')).toBe(false)
  expect(matchLine('bash --rcfile=/opt/bin/my-wrapper -i', '/opt/bin/my-wrapper')).toBe(false)
  expect(matchLine('bash --init-file /opt/bin/my-wrapper -i', '/opt/bin/my-wrapper')).toBe(false)
  expect(matchLine('bash -c /opt/bin/my-wrapper', '/opt/bin/my-wrapper')).toBe(false)
  expect(matchLine('bash -lc /opt/bin/my-wrapper', '/opt/bin/my-wrapper')).toBe(false)
  expect(matchLine('bash -is /opt/bin/my agent.sh')).toBe(false)
  expect(matchLine('bash -s /opt/bin/my agent.sh')).toBe(false)
  expect(matchLine('bash -e /opt/bin/my agent.sh')).toBe(true)
  expect(matchLine('bash -- /opt/bin/my agent.sh')).toBe(true)
  expect(matchLine('bash -o pipefail /opt/bin/my agent.sh')).toBe(true)
  expect(matchLine('bash /opt/bin/my agent.sh.bak')).toBe(false)

  const psLineCases: [string, string, boolean][] = [
    ['pwsh -ExecutionPolicy Bypass -File /tmp/wrapper.ps1', '/tmp/wrapper.ps1', true],
    ['pwsh -ExecutionPolicy Bypass -File /tmp/wrapper.ps1 extra', '/tmp/wrapper.ps1', true],
    ['pwsh -ex Bypass -File /tmp/wrapper.ps1', '/tmp/wrapper.ps1', true],
    ['pwsh -ExecutionPolicy:Bypass -File /tmp/wrapper.ps1', '/tmp/wrapper.ps1', true],
    [
      'powershell.exe -ExecutionPolicy Bypass -File C:\\scripts\\run.ps1',
      'C:\\scripts\\run.ps1',
      true
    ],
    ['pwsh -File /tmp/wrapper.ps1', '/tmp/wrapper.ps1', true],
    ['pwsh /tmp/wrapper.ps1', '/tmp/wrapper.ps1', true],
    ['pwsh -NoProfile /tmp/wrapper.ps1', '/tmp/wrapper.ps1', true],
    ['pwsh -NoExit -File /tmp/wrapper.ps1', '/tmp/wrapper.ps1', false],
    ['pwsh -NoE -File /tmp/wrapper.ps1', '/tmp/wrapper.ps1', false],
    ['pwsh /NoExit -File C:\\w.ps1', 'C:\\w.ps1', false],
    ['pwsh -ExecutionPolicy Bypass -NoExit -File /tmp/wrapper.ps1', '/tmp/wrapper.ps1', false],
    // -NoExit AFTER `-File <script>` is a script argument, not a PowerShell switch:
    ['pwsh -File /tmp/wrapper.ps1 -NoExit', '/tmp/wrapper.ps1', true],
    ['pwsh -Command "Write-Host hi"', 'Write-Host hi', false],
    ['pwsh -c "echo hi"', 'echo hi', false],
    ['pwsh -EncodedCommand AAAA', 'AAAA', false],
    ['pwsh -NoProfile -NonInteractive', '/tmp/wrapper.ps1', false]
  ]
  for (const [line, target, expected] of psLineCases) {
    expect(isShellScriptWrapperCommandLine(line, target)).toBe(expected)
  }

  const psArgCases: [string, string[], string | null][] = [
    ['pwsh', ['-ExecutionPolicy', 'Bypass', '-File', '/tmp/wrapper.ps1'], '/tmp/wrapper.ps1'],
    ['pwsh', ['-ex', 'Bypass', '-File', '/tmp/wrapper.ps1'], '/tmp/wrapper.ps1'],
    [
      'powershell.exe',
      ['-ExecutionPolicy', 'Bypass', '-File', 'C:\\scripts\\run.ps1'],
      'C:\\scripts\\run.ps1'
    ],
    ['pwsh', ['/tmp/wrapper.ps1'], '/tmp/wrapper.ps1'],
    ['pwsh', ['-File', '/tmp/wrapper.ps1', '-NoExit'], '/tmp/wrapper.ps1'],
    ['pwsh', ['-NoExit', '-File', '/tmp/wrapper.ps1'], null],
    ['pwsh', ['-NoE', '-File', '/tmp/wrapper.ps1'], null],
    ['pwsh', ['-File'], null],
    ['pwsh', ['-Command', 'Write-Host 1'], null],
    ['pwsh', ['-NoProfile'], null]
  ]
  for (const [command, commandArgs, expected] of psArgCases) {
    expect(
      await resolveCustomCliPromptScriptTarget(
        {
          command,
          commandArgs,
          localHome: '/home/local',
          isRemoteScope: false,
          remainingBudgetMs: 10_000
        },
        async () => null
      )
    ).toBe(expected)
  }

  // Fish -C / --init-command runs init code then an interactive prompt (not a script run); bash -C is noclobber and runs the script.
  const fishLineCases: [string, string, boolean][] = [
    ['fish --no-config -i -C /opt/bin/wrapper', '/opt/bin/wrapper', false],
    ['fish -iC /opt/bin/wrapper', '/opt/bin/wrapper', false],
    ['fish --init-command /opt/bin/wrapper', '/opt/bin/wrapper', false],
    ['fish --init-command=/opt/bin/wrapper', '/opt/bin/wrapper', false],
    ['fish -c /opt/bin/wrapper', '/opt/bin/wrapper', false],
    ['fish /opt/bin/wrapper', '/opt/bin/wrapper', true],
    ['bash -C /opt/bin/wrapper', '/opt/bin/wrapper', true]
  ]
  for (const [line, target, expected] of fishLineCases) {
    expect(isShellScriptWrapperCommandLine(line, target)).toBe(expected)
  }

  const fishArgCases: [string[], string | null][] = [
    [['--no-config', '-i', '-C', '/opt/bin/wrapper'], null],
    [['-iC', '/opt/bin/wrapper'], null],
    [['--init-command', '/opt/bin/wrapper'], null],
    [['--init-command=/opt/bin/wrapper'], null],
    [['/opt/bin/wrapper'], '/opt/bin/wrapper']
  ]
  for (const [commandArgs, expected] of fishArgCases) {
    expect(
      await resolveCustomCliPromptScriptTarget(
        {
          command: 'fish',
          commandArgs,
          localHome: '/home/local',
          isRemoteScope: false,
          remainingBudgetMs: 10_000
        },
        async () => null
      )
    ).toBe(expected)
  }
  expect(
    await resolveCustomCliPromptScriptTarget(
      {
        command: 'bash',
        commandArgs: ['-C', '/opt/bin/wrapper'],
        localHome: '/home/local',
        isRemoteScope: false,
        remainingBudgetMs: 10_000
      },
      async () => null
    )
  ).toBe('/opt/bin/wrapper')

  // Option values with spaces must span across whitespace-separated fragments in flattened ps output.
  const boundaryLineCases: [string, string, boolean][] = [
    ['bash --rcfile /tmp/custom rc /opt/bin/wrapper', '/opt/bin/wrapper', true],
    ['bash --rcfile /tmp/custom rc /opt/bin/wrapper --arg', '/opt/bin/wrapper', true],
    // Startup-file value identical to script path still has no script operand proof:
    ['bash --rcfile /opt/bin/wrapper -i', '/opt/bin/wrapper', false],
    ['bash --rcfile /opt/bin/wrapper', '/opt/bin/wrapper', false],
    // Another script before the candidate is a stray operand and disqualifies it:
    ['bash /opt/bin/other.sh /opt/bin/wrapper', '/opt/bin/wrapper', false],
    ['bash -c /opt/bin/wrapper', '/opt/bin/wrapper', false],
    ['pwsh -WorkingDirectory C:\\my dir -File /tmp/w.ps1', '/tmp/w.ps1', true]
  ]
  for (const [line, target, expected] of boundaryLineCases) {
    expect(isShellScriptWrapperCommandLine(line, target)).toBe(expected)
  }
  expect(
    await resolveCustomCliPromptScriptTarget(
      {
        command: 'bash',
        commandArgs: ['--rcfile', '/tmp/custom rc', '/opt/bin/wrapper'],
        localHome: '/home/local',
        isRemoteScope: false,
        remainingBudgetMs: 10_000
      },
      async () => null
    )
  ).toBe('/opt/bin/wrapper')
})

it('matches shell-expanded ~/ commands by full path and refuses same-basename paths elsewhere', () => {
  const expanded = expandHomePrefix('~/bin/my-wrapper', '/home/test-user')
  expect(expanded).toBe('/home/test-user/bin/my-wrapper')
  expect(expandHomePrefix('/opt/bin/my-wrapper', '/home/test-user')).toBe('/opt/bin/my-wrapper')

  expect(
    isShellScriptWrapperCommandLine('bash /home/test-user/bin/my-wrapper --flag', expanded)
  ).toBe(true)
  expect(isShellScriptWrapperCommandLine('bash /other-user/bin/my-wrapper', expanded)).toBe(false)
  expect(isShellScriptWrapperCommandLine('bash /home/test-user/bin/my-wrapper.bak', expanded)).toBe(
    false
  )

  const flags = { shellInFrontByPaint: false, attributedPaint: false }
  return expect(
    readCustomCliPromptForegroundEvidence(
      'pty-1',
      flags,
      {
        inspectProcess: async () => ({
          foregroundProcess: 'bash',
          hasChildProcesses: true,
          foregroundCommandLines: ['bash /home/test-user/bin/my-wrapper']
        })
      },
      async () => 'bash',
      expanded
    )
  ).resolves.toBe(true)
})

it('resolves ~/ prompt targets against remote SSH home or preset HOME without suffix matching', async () => {
  const lookup = vi.fn(async (_budgetMs: number) => '/home/remote-user')
  const base: {
    commandArgs: readonly string[]
    localHome: string
    remainingBudgetMs: number
  } = {
    commandArgs: [],
    localHome: '/home/local-user',
    remainingBudgetMs: 10_000
  }

  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: '/opt/bin/wrapper', isRemoteScope: true },
      lookup
    )
  ).toBe('/opt/bin/wrapper')
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: '~/bin/wrapper', envHome: '/preset/home', isRemoteScope: true },
      lookup
    )
  ).toBe('/preset/home/bin/wrapper')
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: '~/bin/wrapper', isRemoteScope: false },
      lookup
    )
  ).toBe('/home/local-user/bin/wrapper')
  expect(lookup).not.toHaveBeenCalled()

  // SSH workspace without explicit HOME: expands ~/ with the remote SSH host's home, not local home.
  const sshResolved = await resolveCustomCliPromptScriptTarget(
    { ...base, command: '~/bin/wrapper', isRemoteScope: true },
    lookup
  )
  expect(sshResolved).toBe('/home/remote-user/bin/wrapper')
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(
    isShellScriptWrapperCommandLine('bash /home/remote-user/bin/wrapper --flag', sshResolved ?? '')
  ).toBe(true)
  expect(isShellScriptWrapperCommandLine('bash /other/bin/wrapper', sshResolved ?? '')).toBe(false)

  const lookupNull = vi.fn(async () => null)
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: '~/bin/wrapper', isRemoteScope: true },
      lookupNull
    )
  ).toBeNull()

  // Zero remaining budget never starts a remote lookup.
  const lookupZero = vi.fn(async () => '/home/remote-user')
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: '~/bin/wrapper', isRemoteScope: true, remainingBudgetMs: 0 },
      lookupZero
    )
  ).toBeNull()
  expect(lookupZero).not.toHaveBeenCalled()
})

it('derives script operand from shell command plus args for readiness and refuses bare shells and -c', async () => {
  const lookup = vi.fn(async () => '/home/remote-user')
  const base = { localHome: '/home/local-user', isRemoteScope: false, remainingBudgetMs: 10_000 }

  const scriptTarget = await resolveCustomCliPromptScriptTarget(
    { ...base, command: 'bash', commandArgs: ['/opt/bin/my-wrapper'] },
    lookup
  )
  expect(scriptTarget).toBe('/opt/bin/my-wrapper')
  expect(lookup).not.toHaveBeenCalled()
  expect(
    isShellScriptWrapperCommandLine('bash /opt/bin/my-wrapper --flag', scriptTarget ?? '')
  ).toBe(true)

  const flags = { shellInFrontByPaint: false, attributedPaint: false }
  expect(
    await readCustomCliPromptForegroundEvidence(
      'pty-1',
      flags,
      {
        inspectProcess: async () => ({
          foregroundProcess: 'bash',
          hasChildProcesses: true,
          foregroundCommandLines: ['bash /opt/bin/my-wrapper']
        })
      },
      async () => 'bash',
      scriptTarget ?? ''
    )
  ).toBe(true)

  expect(
    await resolveCustomCliPromptScriptTarget(
      {
        ...base,
        command: 'bash',
        commandArgs: ['--rcfile', '/tmp/custom-rc', '/opt/bin/my-wrapper']
      },
      lookup
    )
  ).toBe('/opt/bin/my-wrapper')

  expect(
    await resolveCustomCliPromptScriptTarget(
      {
        ...base,
        command: 'bash',
        commandArgs: ['~/bin/my-wrapper'],
        envHome: '/preset/home'
      },
      lookup
    )
  ).toBe('/preset/home/bin/my-wrapper')
  expect(
    await resolveCustomCliPromptScriptTarget(
      {
        ...base,
        command: 'bash',
        commandArgs: ['~/bin/my-wrapper'],
        isRemoteScope: true
      },
      lookup
    )
  ).toBe('/home/remote-user/bin/my-wrapper')

  expect(
    await resolveCustomCliPromptScriptTarget({ ...base, command: 'bash', commandArgs: [] }, lookup)
  ).toBeNull()
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: 'bash', commandArgs: ['-c', 'echo hi'] },
      lookup
    )
  ).toBeNull()
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: 'bash', commandArgs: ['-lc', 'echo hi'] },
      lookup
    )
  ).toBeNull()
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: 'bash', commandArgs: ['-is', '/opt/bin/my-wrapper'] },
      lookup
    )
  ).toBeNull()
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: 'bash', commandArgs: ['-s', '/tmp/wrapper'] },
      lookup
    )
  ).toBeNull()
  expect(
    await resolveCustomCliPromptScriptTarget(
      { ...base, command: 'bash', commandArgs: ['--rcfile', '/opt/bin/my-wrapper'] },
      lookup
    )
  ).toBeNull()
})

it('reads argv script lines from inspectProcess for shell-named foreground', async () => {
  const flags = { shellInFrontByPaint: false, attributedPaint: false }
  const inspectScript = vi.fn(async () => ({
    foregroundProcess: 'bash',
    hasChildProcesses: true,
    foregroundCommandLines: ['bash /opt/bin/my-wrapper']
  }))
  const scriptWrapper = { confirmShellForeground: vi.fn(), inspectProcess: inspectScript }
  expect(
    await readCustomCliPromptForegroundEvidence(
      'pty-1',
      flags,
      scriptWrapper,
      async () => 'bash',
      '/opt/bin/my-wrapper'
    )
  ).toBe(true)
  expect(inspectScript).toHaveBeenCalledWith('pty-1', { includeForegroundCommandLines: true })
  expect(scriptWrapper.confirmShellForeground).not.toHaveBeenCalled()

  const idleShell = {
    confirmShellForeground: vi.fn(async () => false),
    inspectProcess: vi.fn(async () => ({
      foregroundProcess: 'bash',
      hasChildProcesses: true,
      childProcessEvidence: 'children' as const,
      foregroundCommandLines: ['bash']
    }))
  }
  expect(
    await readCustomCliPromptForegroundEvidence(
      'pty-1',
      flags,
      idleShell,
      async () => 'bash',
      '/opt/bin/my-wrapper'
    )
  ).toBe(false)
})

it('withDeadlineBudget bounds hung reads and does not start work once budget is spent', async () => {
  vi.useFakeTimers()
  let settled: boolean | undefined
  const hungRead = new Promise<boolean>(() => {})
  void withDeadlineBudget(() => hungRead, 5, false).then((value) => {
    settled = value
  })
  await vi.advanceTimersByTimeAsync(4)
  expect(settled).toBeUndefined()
  await vi.advanceTimersByTimeAsync(2)
  expect(settled).toBe(false)
  expect(vi.getTimerCount()).toBe(0)

  const work = vi.fn(async () => true)
  expect(await withDeadlineBudget(work, 0, false)).toBe(false)
  expect(work).not.toHaveBeenCalled()

  expect(await withDeadlineBudget(() => Promise.resolve(true), 100, false)).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('writes bracketed prompt only when write succeeds, shell is not in front, generation current, handle matches and signal is live', () => {
  expect(
    writeCustomCliPromptOnHost(
      { getPtyId: () => 'pty-1', write: () => false },
      'term-1',
      'pty-1',
      'hello',
      undefined,
      () => false,
      () => true
    )
  ).toBe(false)

  const write = vi.fn((ptyId: string, data: string, inputKind: string) =>
    Boolean(ptyId && data && inputKind)
  )
  const host = { getPtyId: () => 'pty-1', write }
  expect(
    writeCustomCliPromptOnHost(
      host,
      'term-1',
      'pty-1',
      'hello',
      undefined,
      () => false,
      () => true
    )
  ).toBe(true)
  expect(write).toHaveBeenCalledTimes(1)
  const [writtenPtyId, writtenData, writtenKind] = write.mock.calls[0] ?? []
  expect(writtenPtyId).toBe('pty-1')
  expect(writtenKind).toBe('launch')
  expect(String(writtenData).startsWith('\x1b[200~hello')).toBe(true)
  expect(String(writtenData).endsWith('\x1b[201~\r')).toBe(true)

  write.mockClear()
  const aborted = new AbortController()
  aborted.abort()
  expect(
    writeCustomCliPromptOnHost(
      host,
      'term-1',
      'pty-1',
      'hello',
      aborted.signal,
      () => false,
      () => true
    )
  ).toBe(false)
  expect(
    writeCustomCliPromptOnHost(
      host,
      'term-1',
      'pty-1',
      'hello',
      undefined,
      () => true,
      () => true
    )
  ).toBe(false)
  expect(
    writeCustomCliPromptOnHost(
      host,
      'term-1',
      'pty-1',
      'hello',
      undefined,
      () => false,
      () => false
    )
  ).toBe(false)
  expect(
    writeCustomCliPromptOnHost(
      { getPtyId: () => 'pty-2', write },
      'term-1',
      'pty-1',
      'hello',
      undefined,
      () => false,
      () => true
    )
  ).toBe(false)
  expect(write).not.toHaveBeenCalled()
})

it('vetoes the write when PTY generation advances or ends during the final foreground read', async () => {
  const ptyGenerations = new PtyLifecycleGenerations()
  const generation = ptyGenerations.of('pty-1')
  const write = vi.fn(() => true)
  const host = { getPtyId: () => 'pty-1', write }

  // Generation captured before final read; provider replaces process under same PTY id during read.
  const staleRead = async () => {
    await Promise.resolve()
    ptyGenerations.advance('pty-1')
    return true
  }
  expect(await staleRead()).toBe(true)
  expect(
    writeCustomCliPromptOnHost(
      host,
      'term-1',
      'pty-1',
      'hello',
      undefined,
      () => false,
      () => ptyGenerations.isCurrent('pty-1', generation)
    )
  ).toBe(false)
  expect(write).not.toHaveBeenCalled()

  // PTY ended and generation forgotten during read: also refused.
  const endGen = ptyGenerations.of('pty-2')
  ptyGenerations.forget('pty-2')
  expect(
    writeCustomCliPromptOnHost(
      { getPtyId: () => 'pty-2', write },
      'term-1',
      'pty-2',
      'hello',
      undefined,
      () => false,
      () => ptyGenerations.isCurrent('pty-2', endGen)
    )
  ).toBe(false)
  expect(write).not.toHaveBeenCalled()

  // Unchanged generation still writes.
  const currentGen = ptyGenerations.of('pty-3')
  expect(
    writeCustomCliPromptOnHost(
      host,
      'term-1',
      'pty-1',
      'hello',
      undefined,
      () => false,
      () => ptyGenerations.isCurrent('pty-3', currentGen)
    )
  ).toBe(true)
  expect(write).toHaveBeenCalledTimes(1)
})

function makeStartupPromptStub(
  ptyGenerations: PtyLifecycleGenerations,
  onInspect?: () => void,
  rebindHandleAfterFirstLookup = false
) {
  let currentPtyId = 'pty-1'
  let lookups = 0
  const writeSpy = vi.fn(() => true)
  const ptysById = new Map<string, Record<string, never>>([['pty-1', {}]])
  const stub = {
    deps: {
      records: { ptysById, ptyGenerations },
      ptyHost: {
        ptyController: {
          inspectProcess: async () => {
            onInspect?.()
            return {
              foregroundProcess: 'bash',
              hasChildProcesses: true,
              foregroundCommandLines: ['bash /opt/bin/my-wrapper']
            }
          }
        }
      }
    },
    readinessHost: () => ({
      getPtyId: () => {
        if (!rebindHandleAfterFirstLookup) {
          return currentPtyId
        }
        lookups += 1
        return lookups === 1 ? 'pty-1' : 'pty-2'
      },
      getForegroundProcess: async () => 'bash',
      subscribeToData: (_ptyId: string, listener: (data: string) => void) => {
        listener('\x1b[?2004l\x1b[?2004h')
        return () => {}
      },
      readRecentOutput: () => undefined,
      write: writeSpy
    })
  }
  return { stub, writeSpy }
}

async function runDeliverCustomCliPrompt(stub: object): Promise<boolean> {
  const result: unknown = await Reflect.apply(
    StartupPromptsPart.prototype.deliverCustomCliStartupPrompt,
    stub,
    ['term-1', 'hello prompt', 10_000, '/opt/bin/my-wrapper']
  )
  return result === true
}

it('refuses prompt write when PTY is replaced under same id during readiness wait or handle rebinds', async () => {
  vi.useFakeTimers()
  const gen1 = new PtyLifecycleGenerations()
  gen1.of('pty-1')
  let firstInspect = true
  const replacedDuringWait = makeStartupPromptStub(gen1, () => {
    if (firstInspect) {
      firstInspect = false
      gen1.advance('pty-1')
    }
  })
  const p1: unknown = Reflect.apply(
    StartupPromptsPart.prototype.deliverCustomCliStartupPrompt,
    replacedDuringWait.stub,
    ['term-1', 'hello prompt', 10_000, '/opt/bin/my-wrapper']
  )
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await p1).toBe(false)
  expect(replacedDuringWait.writeSpy).not.toHaveBeenCalled()

  // Handle rebind: initial lookup sees pty-1, wait resolves pty-2 -> ids differ so refused.
  const gen2 = new PtyLifecycleGenerations()
  const rebound = makeStartupPromptStub(gen2, undefined, true)
  const reboundPromise = runDeliverCustomCliPrompt(rebound.stub)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await reboundPromise).toBe(false)
  expect(rebound.writeSpy).not.toHaveBeenCalled()

  // Positive control: no replacement, same pty id throughout -> delivers once.
  const gen3 = new PtyLifecycleGenerations()
  const intact = makeStartupPromptStub(gen3)
  const intactPromise = runDeliverCustomCliPrompt(intact.stub)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await intactPromise).toBe(true)
  expect(intact.writeSpy).toHaveBeenCalledTimes(1)
})
