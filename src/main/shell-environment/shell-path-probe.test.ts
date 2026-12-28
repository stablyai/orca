// Guards cross-platform PATH hydration regression: fish stores PATH as a list, so quoting "$PATH"
// emits space-separated entries that parseCapturedPath(':') collapsed into one invalid directory.
import { expect, it } from 'vitest'
import { parseCapturedPath, shellPathProbe } from './shell-path-probe'

it.runIf(process.platform !== 'win32')(
  'joins fish PATH with colons instead of space-joining "$PATH"',
  () => {
    const probe = shellPathProbe('/opt/homebrew/bin/fish')

    expect(probe.args).toEqual([
      '-ilc',
      "printf '%s' '__ORCA_SHELL_PATH__'; string join -- ':' $PATH; printf '%s' '__ORCA_SHELL_PATH__'"
    ])
    expect(probe.pathDelimiter).toBe(':')
    expect(
      parseCapturedPath(
        '__ORCA_SHELL_PATH__/opt/homebrew/bin:/Applications/Visual Studio Code.app/Contents/Resources/app/bin:/usr/bin\n__ORCA_SHELL_PATH__',
        probe.pathDelimiter
      )
    ).toEqual([
      '/opt/homebrew/bin',
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin',
      '/usr/bin'
    ])
  }
)
