import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { TerminalOscCwdTitleScanner } from '../../../daemon/emulation/terminal-osc-cwd-title-scanner'
import { TerminalCwdTracker } from './terminal-cwd-tracker'
import { wslAutomountRoots } from '../../../wsl/filesystem/wsl-automount-roots'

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

it('maps a WSL pane folder under a custom automount root to its Windows drive', () => {
  // wsl.conf `[automount] root = /` mounts C: at /c, not /mnt/c.
  wslAutomountRoots.set('ubuntu', '/')
  try {
    const tracker = new TerminalCwdTracker({
      getPty: () => undefined,
      getWslDistro: () => 'Ubuntu'
    })
    const cwdOf = (path: string) => tracker.recordOutput('pty-wsl', `\x1b]7;file://${path}\x07`).cwd
    expect(cwdOf('/c/Users/me/repo')).toBe('C:\\Users\\me\\repo')
    expect(cwdOf('/home/me/repo')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\me\\repo')
  } finally {
    wslAutomountRoots.delete('ubuntu')
  }
})
