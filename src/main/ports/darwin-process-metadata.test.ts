import { describe, expect, it, vi } from 'vitest'

vi.mock('./port-scan-command-client', () => ({
  runPortScanCommand: vi.fn(async (command: string) => ({
    // Captured from /usr/sbin/lsof -Fn for cwds `/private/tmp/proj\ect` and `/private/tmp/tab<TAB>dir`.
    stdout:
      command === '/usr/sbin/lsof'
        ? 'p101\nfcwd\nn/private/tmp/proj\\\\ect\np102\nfcwd\nn/private/tmp/tab\\tdir\n'
        : '  101 Thu Sep  3 16:02:01 2026 node /private/tmp/server.js --dev\n'
  }))
}))

import { loadDarwinProcessMetadata } from './darwin-process-metadata'

describe('loadDarwinProcessMetadata', () => {
  it('decodes lsof name escapes in the cwd', async () => {
    const metadata = await loadDarwinProcessMetadata(new Set([101, 102]))
    expect(metadata.get(101)?.cwd).toBe('/private/tmp/proj\\ect')
    expect(metadata.get(102)?.cwd).toBe('/private/tmp/tab\tdir')
  })

  it('separates the local ps start time from the mutable command line', async () => {
    const metadata = await loadDarwinProcessMetadata(new Set([101]))
    expect(metadata.get(101)).toMatchObject({
      creationTimeMs: new Date(2026, 8, 3, 16, 2, 1).getTime(),
      commandLine: 'node /private/tmp/server.js --dev'
    })
  })
})
