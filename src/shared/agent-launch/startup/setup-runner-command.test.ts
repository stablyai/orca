import { expect, it } from 'vitest'
import { applySetupAutoCloseSetting, exitedOnSetupSuccess } from './setup-runner-command'

const run = 'bash /r/setup-runner.sh'
const cmdRun = 'cmd.exe /c "C:\\r\\setup-runner.cmd"'
const psExit = '; if ($LASTEXITCODE -eq 0) { exit 79 }'
const on = (terminalWindowsShell?: string) => ({
  closeSetupTabOnSuccess: true,
  terminalWindowsShell
})

it('gives each shell an auto-close clause it can parse', () => {
  const cmd = { family: 'cmd' } as const
  const gitBash = { family: 'posix' } as const
  expect(applySetupAutoCloseSetting(run, 'posix', undefined, {})).toBe(run)
  expect(applySetupAutoCloseSetting(run, 'posix', undefined, on())).toBe(`${run} && exit 79`)
  expect(applySetupAutoCloseSetting(run, 'windows', gitBash, on('powershell.exe'))).toBe(
    `${run} && exit 79`
  )
  expect(applySetupAutoCloseSetting(cmdRun, 'windows', cmd, on('C:\\Windows\\cmd.exe'))).toBe(
    `${cmdRun} && exit 79`
  )
  // Windows PowerShell 5.1 cannot parse `&&`; it is also what an unset shell falls back to.
  expect(applySetupAutoCloseSetting(cmdRun, 'windows', cmd, on('pwsh.exe'))).toBe(
    `${cmdRun}${psExit}`
  )
  expect(applySetupAutoCloseSetting(cmdRun, 'windows', cmd, on(''))).toBe(`${cmdRun}${psExit}`)
  // A remote Windows host picks its own shell, so the command stays as it is.
  expect(applySetupAutoCloseSetting(cmdRun, 'windows', undefined, on('cmd.exe'))).toBe(cmdRun)
})

it('takes only the clause and its own exit code for a successful setup', () => {
  expect(exitedOnSetupSuccess(`${run} && exit 79`, 79)).toBe(true)
  expect(exitedOnSetupSuccess(`${cmdRun}${psExit}`, 79)).toBe(true)
  // A shell that quits on its own before setup is delivered exits 0.
  expect(exitedOnSetupSuccess(`${run} && exit 79`, 0)).toBe(false)
  expect(exitedOnSetupSuccess(`${run} && exit 79`, 1)).toBe(false)
  expect(exitedOnSetupSuccess(run, 79)).toBe(false)
})
