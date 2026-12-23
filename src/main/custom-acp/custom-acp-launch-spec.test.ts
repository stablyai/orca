import { expect, it } from 'vitest'
import { customAcpInvocation } from './custom-acp-launch-spec'

it.each(['star', 'star.exe', 'star.cmd', 'star.bat', 'star.com'])(
  'starts StarFactory %s in ACP mode',
  (configuredProgram) => {
    expect(
      customAcpInvocation({ command: configuredProgram, configuredProgram, prefixArgs: [] })
    ).toEqual({ command: configuredProgram, configuredProgram, prefixArgs: ['acp'] })
  }
)

it('preserves explicitly configured arguments and other executables', () => {
  expect(
    customAcpInvocation({
      command: 'star.cmd',
      configuredProgram: 'star.cmd',
      prefixArgs: ['--help']
    })
  ).toEqual({ command: 'star.cmd', configuredProgram: 'star.cmd', prefixArgs: ['--help'] })
  expect(
    customAcpInvocation({ command: 'other', configuredProgram: 'other.cmd', prefixArgs: [] })
  ).toEqual({ command: 'other', configuredProgram: 'other.cmd', prefixArgs: [] })
})
