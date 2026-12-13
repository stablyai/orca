import { describe, expect, it, vi } from 'vitest'

vi.mock('./port-scan-command-client', () => ({
  runPortScanCommand: vi.fn(async (command: string) => ({
    // Captured from /usr/sbin/lsof -Fn for cwds `/private/tmp/proj\ect` and `/private/tmp/tab<TAB>dir`.
    stdout:
      command === '/usr/sbin/lsof'
        ? 'p101\nfcwd\nn/private/tmp/proj\\\\ect\np102\nfcwd\nn/private/tmp/tab\\tdir\n'
        : ''
  }))
}))

import { loadDarwinProcessMetadata } from './darwin-process-metadata'

describe('loadDarwinProcessMetadata', () => {
  it('decodes lsof name escapes in the cwd', async () => {
    const metadata = await loadDarwinProcessMetadata(new Set([101, 102]))
    expect(metadata.get(101)?.cwd).toBe('/private/tmp/proj\\ect')
    expect(metadata.get(102)?.cwd).toBe('/private/tmp/tab\tdir')
  })
})
