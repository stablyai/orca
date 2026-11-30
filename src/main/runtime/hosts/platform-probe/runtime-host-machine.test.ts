import { describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { parseWindowsComputerSystem } from './host-machine-probe-parsing'
import { WINDOWS_COMPUTER_SYSTEM_COMMAND } from './runtime-host-machine'

// PowerShell 5.1 writes the OEM code page, which runProcess decodes as UTF-8; the preamble keeps a CJK model name intact.
const FIXED_CIM =
  "$c = [pscustomobject]@{ PCSystemType = 2; Model = '惠普暗影精灵'; Manufacturer = '惠普'; SystemFamily = '暗影精灵' }; " +
  '$o = [pscustomobject]@{ ProductType = 1 };'

describe('WINDOWS_COMPUTER_SYSTEM_COMMAND', () => {
  it.skipIf(process.platform !== 'win32')(
    'round-trips a CJK machine model through the real Windows PowerShell probe',
    async () => {
      // Real production command, with only the live CIM query swapped for fixed CJK values.
      const command = WINDOWS_COMPUTER_SYSTEM_COMMAND.replace(
        '$c = Get-CimInstance Win32_ComputerSystem; $o = Get-CimInstance Win32_OperatingSystem;',
        FIXED_CIM
      )
      expect(command).not.toBe(WINDOWS_COMPUTER_SYSTEM_COMMAND)
      const result = await runProcess({
        program: windowsPowerShellPath(),
        args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
        timeoutMs: 30_000,
        maxOutputBytes: 64 * 1024
      })
      expect(parseWindowsComputerSystem(result.stdout)).toEqual({
        kind: 'laptop',
        model: '惠普暗影精灵'
      })
    },
    40_000
  )
})
