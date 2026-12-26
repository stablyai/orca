import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { TerminalOscCwdTitleScanner } from '../../../daemon/emulation/terminal-osc-cwd-title-scanner'

class CwdProbeRuntime extends OrcaRuntimeService {
  trackedCwd(ptyId: string): string | undefined {
    return this.parts.records.terminalCwds.cwdOf(ptyId)
  }
  osc7ScanTail(ptyId: string): string | undefined {
    return this.parts.records.terminalCwds['scanTails'].get(ptyId)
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
    runtime.parts.registry.registerPty(ptyId, 'repo::/wt', null)
    runtime.parts.ingestion.onPtyData(ptyId, output.slice(0, split), 1)
    runtime.parts.ingestion.onPtyData(ptyId, output.slice(split), 2)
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
