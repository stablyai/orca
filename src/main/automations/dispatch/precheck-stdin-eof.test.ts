import { expect, it } from 'vitest'
import {
  quoteCmdDoubleQuoted,
  quotePosixShell
} from '../../../shared/shell/launch/shell-argument-quoting'
import { runAutomationPrecheck } from './precheck-runner'

it('gives a precheck that reads stdin to EOF an empty input stream', async () => {
  const quote = process.platform === 'win32' ? quoteCmdDoubleQuoted : quotePosixShell
  const command = [
    process.execPath,
    '-e',
    "process.stdin.resume().on('end', () => console.log('eof'))"
  ]
    .map(quote)
    .join(' ')

  await expect(
    runAutomationPrecheck({
      precheck: { command, timeoutSeconds: 2 },
      target: { type: 'local', cwd: process.cwd() }
    })
  ).resolves.toMatchObject({
    exitCode: 0,
    timedOut: false,
    stdout: 'eof\n',
    stderr: '',
    error: null
  })
})
