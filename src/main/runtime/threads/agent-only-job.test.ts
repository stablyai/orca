import { describe, expect, it } from 'vitest'
import { runsOnlyAgent } from './agent-only-job'

const SHELL = 10
const row = (pid: number, ppid: number, command: string, pgid = pid, tpgid = 20) => ({
  pid,
  ppid,
  command,
  pgid,
  tpgid,
  stat: 'S'
})
/** A shell with Claude in front, which itself started a server. */
const terminal = [row(SHELL, 1, '-zsh'), row(20, SHELL, 'claude'), row(21, 20, 'node server.js')]
const alone = (...more: ReturnType<typeof row>[]) =>
  runsOnlyAgent([...terminal, ...more], SHELL, 'claude')

describe('whether closing a terminal ends only its agent', () => {
  it('counts what the agent started as the agent', () => {
    expect(alone()).toBe(true)
    expect(alone(row(99, 1, 'npm run dev', 99, 77))).toBe(true)
  })

  it('sees every other job of the terminal', () => {
    expect(alone(row(30, SHELL, 'npm run dev'))).toBe(false)
    // Its script has returned, so its parent is gone.
    expect(alone(row(30, 1, 'node api.js'))).toBe(false)
    expect(alone(row(30, SHELL, 'bash deploy.sh'))).toBe(false)
    // It left the terminal, but not the shell.
    expect(alone(row(30, SHELL, 'server', 30, -1))).toBe(false)
    // It reads a script from a file, which its command does not say.
    expect(alone(row(30, SHELL, 'bash -s'))).toBe(false)
    // A server in a shell that left the terminal.
    expect(alone(row(30, SHELL, 'bash -i', 30, 30), row(31, 30, 'node api.js', 31, 30))).toBe(false)
    // A recorder with a terminal of its own.
    expect(alone(row(30, SHELL, 'script log'), row(31, 30, 'make', 31, 31))).toBe(false)
  })

  it('looks through a shell inside the shell, at the jobs of both', () => {
    const nested = [row(SHELL, 1, '-zsh'), row(15, SHELL, 'bash'), row(20, 15, 'claude')]
    expect(runsOnlyAgent(nested, SHELL, 'claude')).toBe(true)
    const nix = [
      row(SHELL, 1, '-zsh'),
      row(15, SHELL, 'bash --rcfile /tmp/rc'),
      row(20, 15, 'claude')
    ]
    expect(runsOnlyAgent(nix, SHELL, 'claude')).toBe(true)
    expect(runsOnlyAgent([...nested, row(30, 15, 'npm run dev')], SHELL, 'claude')).toBe(false)
  })

  it('does not take a program with its own terminal in front for the agent', () => {
    const wrapped = [
      row(SHELL, 1, '-zsh'),
      row(20, SHELL, 'pipenv shell'),
      row(40, 20, 'bash -i', 40, 42),
      row(41, 40, 'python manage.py runserver', 41, 42),
      row(42, 40, 'claude', 42, 42)
    ]
    expect(runsOnlyAgent(wrapped, SHELL, 'claude')).toBe(false)
  })

  it('does not close an editor over the agent in its shell', () => {
    const editor = [row(SHELL, 1, '-zsh'), row(12, SHELL, 'vim notes.md'), row(13, 12, 'zsh')]
    expect(runsOnlyAgent([...editor, row(20, 13, 'claude')], SHELL, 'claude')).toBe(false)
    // Started from the editor itself, in its own group.
    const inside = [
      row(SHELL, 1, '-zsh'),
      row(12, SHELL, 'vim notes.md', 20),
      row(20, 12, 'claude')
    ]
    expect(runsOnlyAgent(inside, SHELL, 'claude')).toBe(false)
  })

  it('takes only what ends with the agent for its launcher', () => {
    const from = (command: string) =>
      runsOnlyAgent(
        [row(SHELL, 1, '-zsh'), row(20, SHELL, command), row(21, 20, 'claude', 20)],
        SHELL,
        'claude'
      )
    const launchers = [
      'npm exec claude',
      'node /usr/bin/npx claude',
      '/usr/bin/uv tool uvx claude',
      'node /usr/bin/claude'
    ]
    expect(launchers.filter((command) => !from(command))).toEqual([])
    // More steps can follow the agent in each of these.
    const scripts = [
      'bash deploy.sh',
      '/bin/bash ./release.sh -c prod',
      '/bin/bash /u/bin/claude',
      'npm run release',
      'bash -c claude make deploy',
      'python3 release.py',
      'node scripts/release.mjs',
      'python3 -i',
      '-zsh'
    ]
    expect(scripts.filter(from)).toEqual([])
    // Not every sh replaces itself with the last command.
    const npx = [
      row(SHELL, 1, '-bash'),
      row(20, SHELL, 'npm exec claude'),
      row(22, 21, 'claude', 20)
    ]
    expect(runsOnlyAgent([...npx, row(21, 20, 'sh -c claude', 20)], SHELL, 'claude')).toBe(true)
    expect(runsOnlyAgent([...npx, row(21, 20, 'sh -c claude; ls', 20)], SHELL, 'claude')).toBe(
      false
    )
  })

  it('looks at the launch command that the process table does not show', () => {
    const gate = 'bash -c eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"'
    const typed = [row(SHELL, 1, '-zsh'), row(20, SHELL, 'claude')]
    const waiting = [row(SHELL, 1, '-zsh'), row(20, SHELL, gate), row(21, 20, 'claude', 20)]
    for (const table of [typed, waiting]) {
      expect(runsOnlyAgent(table, SHELL, 'claude', "claude '--model' 'a;b'")).toBe(true)
      expect(runsOnlyAgent(table, SHELL, 'claude', "cd '/a b' && env A=1 claude --x")).toBe(true)
      const goesOn = [
        'cd /a && claude && make',
        'npx -y @anthropic-ai/claude-code; echo claude done',
        "claude $'it\\'s' ; make",
        'eval "claude ; make"',
        '. ./start.sh; make deploy',
        'source ./start.sh'
      ]
      expect(goesOn.filter((line) => runsOnlyAgent(table, SHELL, 'claude', line))).toEqual([])
      expect(runsOnlyAgent(table, SHELL, 'claude', 'claude; make deploy')).toBe(false)
      expect(runsOnlyAgent(table, SHELL, 'claude', "claude 'x\\' ; make deploy")).toBe(false)
    }
    // Unknown, it may have more steps.
    expect(runsOnlyAgent(waiting, SHELL, 'claude')).toBe(false)
  })

  it('looks at what the shell of the terminal itself was given to do', () => {
    const under = (root: string) =>
      runsOnlyAgent([row(SHELL, 1, root), row(20, SHELL, 'claude')], SHELL, 'claude')
    const prompts = [
      '-zsh',
      '/bin/bash --rcfile /u/rcfile',
      '/bin/bash --rcfile /Users/u/Library/Application Support/orca/1/shell-ready/bash/rcfile',
      'bash -O globstar',
      'pwsh -NoLogo -NoExit -EncodedCommand JABf',
      '/usr/bin/fish -l -C function __orca_shell_ready_marker; end'
    ]
    expect(prompts.filter((root) => !under(root))).toEqual([])
    const scripts = [
      'bash -c claude; make deploy',
      'zsh -lic work',
      'bash work.sh',
      'fish -C claude; make deploy',
      'pwsh -cwa claude; make deploy',
      'pwsh -NoExit -co claude; make deploy'
    ]
    expect(scripts.filter(under)).toEqual([])
  })

  it('knows the helpers that zsh prompts keep running', () => {
    const pure = [row(50, SHELL, 'zsh -i', 50, 50), row(51, 50, 'cat', 50, 50)]
    expect(alone(...pure)).toBe(true)
    const powerlevel10k = [
      row(60, 1, 'zsh'),
      row(61, 60, '/u/.cache/gitstatus/gitstatusd-linux-x86_64 -G v1')
    ]
    expect(alone(...powerlevel10k)).toBe(true)
  })

  it('tells jobs apart in a shell without job control', () => {
    const shared = [row(SHELL, 1, 'pwsh', 10, 10), row(20, SHELL, 'claude', 10, 10)]
    expect(runsOnlyAgent(shared, SHELL, 'claude')).toBe(true)
    const job = row(30, SHELL, 'npm run dev', 10, 10)
    expect(runsOnlyAgent([...shared, job], SHELL, 'claude')).toBe(false)
  })
})
