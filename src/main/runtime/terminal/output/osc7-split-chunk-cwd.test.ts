import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { TerminalOscCwdTitleScanner } from '../../../daemon/emulation/terminal-osc-cwd-title-scanner'

class CwdProbeRuntime extends OrcaRuntimeService {
  trackedCwd(ptyId: string): string | undefined {
    return this.terminalCwds.cwdOf(ptyId)
  }
  osc7ScanTail(ptyId: string): string | undefined {
    return this.terminalCwds['scanTails'].get(ptyId)
  }
}

it.each([
  { terminator: 'BEL', report: '\x1b]7;file://localhost/Users/me/proj\x07' },
  { terminator: 'ST', report: '\x1b]7;file://localhost/Users/me/proj\x1b\\' }
])('keeps an OSC 7 cwd ($terminator) split at any index of the output', ({ report }) => {
  const runtime = new CwdProbeRuntime(null)
  const output = `$ \x1b[0m${report}\x1b]2;proj\x1b\\\x1b[?25h`
  const missed: string[] = []
  for (let split = 1; split < output.length; split += 1) {
    const ptyId = `pty-${split}`
    runtime.registerPty(ptyId, 'repo::/wt', null)
    runtime.onPtyData(ptyId, output.slice(0, split), 1)
    runtime.onPtyData(ptyId, output.slice(split), 2)
    if (runtime.trackedCwd(ptyId) !== '/Users/me/proj') {
      missed.push(`runtime cwd @${split}`)
    }

    const scanner = new TerminalOscCwdTitleScanner()
    scanner.scan(output.slice(0, split))
    scanner.scan(output.slice(split))
    if (scanner.cwd !== '/Users/me/proj') {
      missed.push(`daemon cwd @${split}`)
    }
    if (scanner.lastTitle !== 'proj') {
      missed.push(`daemon title @${split}`)
    }
  }
  expect(missed).toEqual([])
})

it.each(['\x1b', '\x1b]', '\x1b]7'])(
  'drops a carried %j and stays on the fast path once the next chunk cannot complete ESC ] 7 ;',
  (fragment) => {
    const runtime = new CwdProbeRuntime(null)
    runtime.registerPty('pty', 'repo::/wt', null)
    runtime.onPtyData('pty', `$ ${fragment}`, 1)
    expect(runtime.osc7ScanTail('pty')).toBe(fragment)
    runtime.onPtyData('pty', 'x\x1b]2;open title', 2)
    expect(runtime.osc7ScanTail('pty')).toBeUndefined()
  }
)
