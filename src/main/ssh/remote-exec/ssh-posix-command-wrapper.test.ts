import { encodePosixPrintfRecords } from '../../../shared/shell/launch/posix-printf-encoding'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  prepareRemoteCommandForPosixShell,
  wrapRemoteCommandForPosixShell
} from './ssh-posix-command-wrapper'

// csh/tcsh read ~/.tcshrc even for `-c`, zsh reads .zshenv, fish reads config.fish: test the parser, not the developer's rc files.
const emptyShellHome = mkdtempSync(join(tmpdir(), 'orca-wrapper-shell-home-'))
afterAll(() => rmSync(emptyShellHome, { recursive: true, force: true }))

it.skipIf(process.platform === 'win32')(
  'keeps incremental printf records byte-bounded and lossless at escape/codepoint boundaries',
  () => {
    const controls = Array.from({ length: 128 }, (_, index) => String.fromCharCode(index)).join('')
    const text = `${'x'.repeat(1023)}🌊${controls}\\c\\012\uFEFF'!%$\`\ud800`.repeat(4)
    const chunks = [...encodePosixPrintfRecords(text)]
    expect(chunks.every((chunk) => Buffer.byteLength(chunk) <= 1024)).toBe(true)
    expect(chunks.every((chunk) => !chunk.includes('\n') && !chunk.includes('\0'))).toBe(true)
    const result = spawnSync('/bin/sh', ['-c', 'printf "%b" "$@"', 'fixture', ...chunks])
    expect(result.status).toBe(0)
    expect(result.stdout).toEqual(Buffer.from(text))
    expect([...encodePosixPrintfRecords('')]).toEqual([''])
  }
)

describe('wrapRemoteCommandForPosixShell', () => {
  it.skipIf(process.platform === 'win32')(
    'passes a long command through a gateway with a 10 KiB exec limit without consuming stdin',
    () => {
      const expected = "line '$`\\ ! ☃\n".repeat(1_000)
      const command = `printf '%s' ${quotePosixShell(expected)}\ncat\nprintf 'diagnostic' >&2\nexit 17`
      const wrapped = wrapRemoteCommandForPosixShell(command)
      // Gateways can silently truncate the exec request before the login shell sees it.
      const forwarded = Buffer.from(wrapped)
        .subarray(0, 10 * 1_024)
        .toString()
      const result = spawnSync('/bin/sh', ['-c', forwarded], {
        encoding: 'utf8',
        input: 'relay-frame\n'
      })

      expect(result.stdout).toBe(`${expected}relay-frame\n`)
      expect(result.stderr).toBe('diagnostic')
      expect(result.status).toBe(17)
    }
  )
})

describe('prepareRemoteCommandForPosixShell', () => {
  const command = [
    `# ${randomBytes(16_384).toString('base64')}`,
    String.raw`printf '%s\n' 'quoted "$HOME\雪'`,
    'printf "stdin=%d\\n" "$(cat | wc -c)"',
    'printf diagnostic >&2',
    'exit 17\n\n'
  ].join('\n')

  it.skipIf(process.platform === 'win32')(
    'delivers a long UTF-8 script intact with empty stdin',
    () => {
      const prepared = prepareRemoteCommandForPosixShell(command, {
        closeStdin: true,
        commandOverStdin: true
      })
      expect(Buffer.byteLength(prepared.remoteCommand)).toBeLessThan(500)
      const result = spawnSync('/bin/sh', ['-c', prepared.remoteCommand], {
        input: prepared.stdinPayload,
        encoding: 'utf8'
      })
      expect(result.stdout).toBe('quoted "$HOME\\雪\nstdin=0\n')
      expect(result.stderr).toBe('diagnostic')
      expect(result.status).toBe(17)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses to execute even when only the last newline is missing',
    () => {
      const prepared = prepareRemoteCommandForPosixShell(command, {
        closeStdin: true,
        commandOverStdin: true
      })
      const result = spawnSync('/bin/sh', ['-c', prepared.remoteCommand], {
        input: prepared.stdinPayload?.slice(0, -1),
        encoding: 'utf8'
      })
      expect(result.status).toBe(99)
      expect(result.stdout).toBe('')
    }
  )
})
