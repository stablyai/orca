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

it('updates the live cwd when a long percent-encoded OSC 7 is split before BEL', () => {
  const cwd = `/${Array.from({ length: 8 }, () => 'é'.repeat(100)).join('/')}`
  const runtime = new CwdProbeRuntime(null)
  runtime.parts.registry.registerPty('pty', 'repo::/wt', null)
  const scanner = new TerminalOscCwdTitleScanner({ pathFlavor: 'posix' })
  const previous = '\x1b]7;file://localhost/tmp\x07'
  const report = `\x1b]7;file://localhost${encodeURI(cwd)}`

  runtime.parts.ingestion.onPtyData('pty', previous, 1)
  scanner.scan(previous)
  runtime.parts.ingestion.onPtyData('pty', report, 2)
  scanner.scan(report)
  expect([runtime.trackedCwd('pty'), scanner.cwd]).toEqual(['/tmp', '/tmp'])

  runtime.parts.ingestion.onPtyData('pty', '\x07', 3)
  scanner.scan('\x07')
  expect([runtime.trackedCwd('pty'), scanner.cwd]).toEqual([cwd, cwd])
})

it('preserves both ends of a long split OSC title in live output and daemon snapshots', () => {
  const runtime = new CwdProbeRuntime(null)
  runtime.parts.registry.registerPty('pty', 'repo::/wt', null)
  const scanner = new TerminalOscCwdTitleScanner()
  const chunks = [`\x1b]2;build: ${'a'.repeat(4200)}`, `${'b'.repeat(512)}\x1b`, '\\']

  for (const chunk of chunks) {
    runtime.parts.ingestion.onPtyData('pty', chunk, 1)
    scanner.scan(chunk)
  }

  const expected = `build: ${'a'.repeat(505)}${'b'.repeat(512)}`
  expect([runtime.parts.output.getTrackedPtyTitle('pty'), scanner.lastTitle]).toEqual([
    expected,
    expected
  ])
})
