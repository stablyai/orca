import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fishRequirementViolation,
  resolveFishBinary
} from '../../../shared/shell/testing/fish-binary-requirement'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import { TerminalHost } from '../terminal-host/terminal-host'

const fishLookup = resolveFishBinary(3)

function findShell(name: string): string {
  return process.platform === 'win32'
    ? ''
    : spawnSync('sh', ['-c', 'command -v -- "$1"', '_', name], { encoding: 'utf8' }).stdout.trim()
}

const ZSH = findShell('zsh')
const BASH = findShell('bash')
const FISH = fishLookup.available ? findShell(fishLookup.path) : ''
const DASH = findShell('dash')
// macOS ships bash 3.2 next to any newer one on PATH; their prompt hooks differ.
const SHELLS = [...new Set([ZSH, BASH, existsSync('/bin/bash') ? '/bin/bash' : '', FISH])].filter(
  Boolean
)

let scratch: string
let home: string
let ran: string
let host: TerminalHost
let output: string
let events: string[]

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'orca-startup-delivery-'))
  home = join(scratch, 'home')
  ran = join(scratch, 'ran.txt')
  mkdirSync(join(home, '.config', 'fish'), { recursive: true })
  // Ubuntu's global zshrc otherwise asks about insecure completion folders on CI machines.
  writeFileSync(join(home, '.zshenv'), 'skip_global_compinit=1\n')
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  vi.stubEnv('XDG_DATA_HOME', join(home, '.local', 'share'))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(scratch, 'user-data'))
  vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '0')
  vi.stubEnv('ORCA_DISABLE_MACOS_LOGIN_SHELL', '1')
  output = ''
  events = []
  host = new TerminalHost({
    spawnSubprocess: createPtySubprocess,
    reportReadinessEvent: (event) => events.push(event)
  })
})

afterEach(async () => {
  await host.dispose()
  vi.unstubAllEnvs()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
})

function writeStartFile(shell: string, body: string): void {
  const file = { zsh: '.zshrc', bash: '.bash_profile', fish: '.config/fish/config.fish' }[
    basename(shell)
  ]
  writeFileSync(join(home, file ?? ''), `${body}\n`)
}

async function start(shell: string, command: string, shellReadyTimeoutMs = 15_000) {
  await host.createOrAttach({
    sessionId: 'pane',
    cols: 100,
    rows: 30,
    cwd: home,
    env: { HOME: home, SHELL: shell, TERM: 'xterm-256color', HISTFILE: join(home, 'history') },
    command,
    shellOverride: shell,
    shellReadySupported: true,
    shellReadyTimeoutMs,
    streamClient: {
      onData: (data) => {
        output += data
        // The pane's terminal answers this query; fish 4 waits for it at every prompt.
        if (data.includes('\x1b[0c')) {
          host.write('pane', '\x1b[?1;2c')
        }
      },
      onExit: () => {}
    }
  })
}

const lines = (path: string): string[] =>
  existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []
// fish 3 draws a prompt without the A marker, but sets the window title first.
const promptCount = (): number => output.split(/\]133;A|\]0;/).length
const eventually = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000 })
/** Asks for one key like Oh My Zsh's update question, gives up after a second, and records what it got. */
const oneKeyQuestion = (shell: string, answer: string): string =>
  basename(shell) === 'fish'
    ? `bash -c 'read -t 1 -n 1 k; echo "<$k>" > ${answer}'`
    : `printf 'Update? [Y/n] '; read -t 1 ${basename(shell) === 'zsh' ? '-k' : '-n'} 1 k; echo "<$k>" > ${answer}`

it('has fish when CI requires it', () => {
  expect(fishRequirementViolation(fishLookup)).toBeNull()
})

describe.skipIf(process.platform === 'win32')(
  'daemon startup command delivery',
  {
    timeout: 40_000
  },
  () => {
    it.each(SHELLS)(
      '%s runs it once, shows it, saves it, and returns to a prompt',
      async (shell) => {
        const answer = join(scratch, 'answer.txt')
        const inherited = join(scratch, 'inherited.txt')
        writeStartFile(shell, `${oneKeyQuestion(shell, answer)}\nenv > ${inherited}`)
        const command = `echo launched >> ${ran}; sleep 30`
        await start(shell, command)
        await eventually(() => expect(lines(ran)).toEqual(['launched']))
        // Nothing was typed at the question, and programs the start file runs never see the command.
        expect(lines(answer)).toEqual(['<>'])
        expect(readFileSync(inherited, 'utf8')).not.toContain('launched')
        expect(stripVTControlCharacters(output).replace(/\s/g, '')).toContain('sleep30')

        const prompts = promptCount()
        host.write('pane', '\x03')
        await eventually(() => expect(promptCount()).toBeGreaterThan(prompts))
        host.write('pane', `history > ${scratch}/history.txt; echo typed >> ${ran}\r`)
        await eventually(() => expect(lines(ran)).toEqual(['launched', 'typed']))
        // fish 3 has no way to add to its history.
        if (shell !== FISH || fishLookup.majorVersion >= 4) {
          expect(readFileSync(join(scratch, 'history.txt'), 'utf8')).toContain('sleep 30')
        }
      }
    )

    it.each(SHELLS)('%s runs a 100 KB command', async (shell) => {
      const text = 'x'.repeat(100_000)
      await start(shell, `printf %s '${text}' > ${ran}`)
      await eventually(() => expect(lines(ran)).toEqual([text]))
    })

    const execCases = [
      [ZSH, `exec ${BASH} --norc --noprofile`],
      [ZSH, `exec ${ZSH} -f`],
      [BASH, `exec ${ZSH} -f`],
      [BASH, `exec ${DASH}`],
      [FISH, `exec ${BASH} --norc --noprofile`],
      [ZSH, `exec ${FISH}`]
    ].filter(([shell, exec]) => shell && exec?.startsWith('exec /'))
    it.each(execCases)(
      '%s types it once after its start file runs `%s`',
      async (shell = '', exec = '') => {
        writeStartFile(shell, exec)
        await start(shell, `echo launched >> ${ran}`, 1_500)
        await eventually(() => expect(lines(ran)).toEqual(['launched']))
        // A second delivery would land before a command typed after the first.
        host.write('pane', `echo typed >> ${ran}\r`)
        await eventually(() => expect(lines(ran)).toEqual(['launched', 'typed']))
      }
    )

    it.skipIf(!ZSH).each([
      ['one-key question', `read -k 1 k; print -r -- "<$k>" > answer.txt`],
      ['password question', `/bin/sh -c 'stty -echo; read k; stty echo; echo "<$k>" > answer.txt'`]
    ])('waits out a %s that outlasts the ready timeout', async (_name, question) => {
      writeStartFile(ZSH, question)
      await start(ZSH, `echo launched >> ${ran}`, 1_500)
      await eventually(() => expect(events).toContain('startup-command-not-typed'))
      expect(lines(join(home, 'answer.txt'))).toEqual([])
      host.write('pane', 'y\r')
      await eventually(() => expect(lines(ran)).toEqual(['launched']))
      expect(lines(join(home, 'answer.txt'))).toEqual(['<y>'])
    })

    it.runIf(process.platform === 'darwin')('types nothing at a login prompt', async () => {
      writeStartFile(ZSH, 'exec /usr/bin/login')
      await start(ZSH, `echo launched >> ${ran}`, 1_500)
      await eventually(() => expect(events).toContain('startup-command-not-typed'))
      expect(output).toContain('login:')
      expect(output).not.toContain('launched')
    })
  }
)
