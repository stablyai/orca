import { describe, expect, it } from 'vitest'
import { parseTccLogVerdict } from './tcc-denial-log-verdict'

const HELPER_PID = 4242

function kernelDenyFor(eventMessage: string): string {
  return parseTccLogVerdict(
    `${JSON.stringify({ eventMessage })}\n{"count":1,"finished":1}\n`,
    { helperPid: HELPER_PID, helperPath: null, appId: 'com.example.app', cwdClass: 'documents' },
    'ok'
  ).kernelDeny
}

describe('kernel denial lines', () => {
  it.each([
    'System Policy: Orca Agents(4242) deny(1) file-read-data /Users/example/Documents/project',
    '3 duplicate reports for System Policy: Orca Agents(4242) deny(1) file-read-data /Users/example/Documents',
    'Sandbox: Orca Agents(4242) deny(1) file-read-data /Users/example/Documents',
    'Sandbox: Orca Agents(4242) System Policy: deny(1) file-read-data /Users/example/Documents'
  ])('counts a denial of the helper: %s', (line) => {
    expect(kernelDenyFor(line)).toBe('yes')
  })

  it.each([
    'System Policy: ls(4243) deny(1) file-read-data /Users/example/Documents',
    'System Policy: Orca Agents(4242) deny(1) file-read-data /Users/example/Library/Application Support/com.apple.TCC/TCC.db',
    'Sandbox: Orca Agents(4242) allow file-read-data /Users/example/Documents'
  ])('ignores other processes, our own access test and allows: %s', (line) => {
    expect(kernelDenyFor(line)).toBe('not_seen')
  })
})
