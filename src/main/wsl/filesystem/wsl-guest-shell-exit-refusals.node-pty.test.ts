// A WSL bridge pane's `exit` wrapper must leave every `exit` the shell refuses, and every `exit`
// a trap or signal handler runs, exactly as without it: same refusals, same exits, and no report.
// Real shells on a real PTY, each run with the wrapper and again with it inert.
import { describe, expect, it } from 'vitest'
import {
  SHELL_TEST_TIMEOUT_MS,
  SHELLS,
  startShell,
  setUpGuestShellDirs,
  writeUserFile
} from './wsl-guest-shell-pty.test-fixture'

setUpGuestShellDirs()

const STOPPED = /[Ss]topped|suspended/
const REFUSED = /stopped jobs|suspended jobs|jobs active|too many arguments/

type Outcome = { exited: boolean; exitCode: number | undefined; markers: string[] }

/** Runs `setup`, then each `exit` line, each waiting for the shell's refusal or its end. */
async function exitsAfter(
  shell: string,
  wsl: boolean,
  setup: 'stopped job' | 'none',
  exits: string[]
): Promise<Outcome> {
  const pane = startShell(shell, wsl)
  // printf's format keeps the markers out of the echoed command line.
  pane.write("printf 'RE%sDY\\n' A")
  await pane.printed('READY')
  if (setup === 'stopped job') {
    // A signal, not Ctrl-Z: node-pty's terminal on macOS has no suspend character.
    pane.write(shell === 'fish' ? 'sleep 300 &; kill -STOP $last_pid' : 'sleep 300 & kill -STOP $!')
    // The shell learns of the stop only when it next reaps its jobs: ask until `jobs` shows it.
    for (
      let attempt = 0;
      pane.isRunning() && !STOPPED.test(pane.output().split('JOBS<').pop() ?? '');
      attempt++
    ) {
      pane.write(`printf 'JO%sS<' BS; jobs; printf '>DO%s${attempt}\\n' NE`)
      await pane.printed(`>DONE${attempt}`)
    }
  }
  for (const [index, line] of exits.entries()) {
    pane.write(line)
    await pane.matched(REFUSED, index + 1)
  }
  // A shell still running answers this; one that exited never does.
  pane.write("printf 'AF%sER\\n' T")
  await pane.printed('AFTER')
  const exited = !pane.isRunning()
  if (!exited) {
    pane.kill()
  }
  const ended = await pane.ended()
  return { exited, exitCode: exited ? ended.exitCode : undefined, markers: ended.markers }
}

describe.each(SHELLS)('%s refusing an exit', (shell) => {
  it.each([
    ['stopped job', ['exit', 'exit']],
    ['stopped job', ['exit 0']],
    ['stopped job', ['exit 0', 'exit 0']],
    ['none', ['exit 1 2']]
  ] as const)(
    'with %s, `%s` behaves as without the wrapper and reports nothing',
    async (setup, exits) => {
      const withWrapper = await exitsAfter(shell, true, setup, [...exits])
      const without = await exitsAfter(shell, false, setup, [...exits])
      expect(withWrapper).toEqual({ ...without, markers: [] })
    },
    // Starts real shells on a PTY twice, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS * 2
  )
})

/**
 * After a failed command the shell, idle at its prompt, gets `signal`, which its user trap answers with `exit`.
 * A shell at its prompt may run that exit only on its next input line, so one follows.
 */
async function signalThenLine(
  shell: string,
  wsl: boolean,
  signal: NodeJS.Signals,
  env: Record<string, string> = {}
) {
  const pane = startShell(shell, wsl, env)
  await pane.awaitPromptAfter('false')
  pane.signal(signal)
  if (pane.isRunning()) {
    pane.write("printf 'AF%sER\\n' T")
  }
  await pane.printed('AFTER')
  if (pane.isRunning()) {
    pane.kill()
  }
  return pane.ended()
}

// A user's hangup handler that exits is a hangup, not the shell's own exit.
const USER_HUP_EXIT: Record<string, [string, string]> = {
  bash: ['.bash_profile', "trap 'exit 1' HUP\n"],
  zsh: ['.zshrc', "trap 'exit 1' HUP\n"],
  fish: [
    '.config/fish/config.fish',
    'function __user_hup --on-signal HUP\n    false\n    exit\nend\n'
  ]
}

describe.each(SHELLS.filter((shell) => shell in USER_HUP_EXIT))(
  '%s with a user HUP handler that exits',
  (shell) => {
    async function hangUp(wsl: boolean) {
      return signalThenLine(shell, wsl, 'SIGHUP')
    }

    it(
      'reports nothing and exits as without the wrapper',
      async () => {
        const removeUserFile = writeUserFile(...USER_HUP_EXIT[shell])
        try {
          const withWrapper = await hangUp(true)
          const without = await hangUp(false)
          expect(withWrapper.markers).toEqual([])
          expect([withWrapper.exitCode, withWrapper.signal]).toEqual([
            without.exitCode,
            without.signal
          ])
        } finally {
          removeUserFile()
        }
      },
      // Starts real shells on a PTY twice, which is slow on a loaded host.
      SHELL_TEST_TIMEOUT_MS * 2
    )
  }
)

describe.skipIf(!SHELLS.includes('sh'))('bash as sh with a user INT trap that exits', () => {
  it(
    'exits with the trap status, 130, as without the wrapper',
    async () => {
      const removeUserFile = writeUserFile('user-env.sh', "trap 'exit' INT\n")
      try {
        const interrupt = (wsl: boolean) =>
          signalThenLine('sh', wsl, 'SIGINT', { ORCA_WSL_USER_ENV: '$HOME/user-env.sh' })
        const withWrapper = await interrupt(true)
        const without = await interrupt(false)
        expect(without.exitCode).toBe(130)
        expect(withWrapper).toMatchObject({ exitCode: 130, markers: [] })
      } finally {
        removeUserFile()
      }
    },
    // Starts real shells on a PTY twice, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS * 2
  )
})
