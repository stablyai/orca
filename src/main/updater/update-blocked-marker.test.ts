import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportUpdateBlockedMarker } from './update-blocked-marker'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('update blocked marker', () => {
  it('reports the UTF-16LE marker the installer writes once, without the profile path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-update-blocked-'))
    dirs.push(dir)
    const markerPath = join(dir, 'update-blocked.txt')
    writeFileSync(
      markerPath,
      '\uFEFFpid=4242\r\nimage=C:\\Users\\Jane Doe\\orca\\José.exe\r\n',
      'utf16le'
    )
    const record = vi.fn()

    await reportUpdateBlockedMarker(markerPath, record)
    await reportUpdateBlockedMarker(markerPath, record)

    expect(record.mock.calls.map(([event, data]) => [event, data])).toEqual([
      ['update_blocked_by_process', { pid: 4242, imageName: 'José.exe' }]
    ])
    expect(existsSync(markerPath)).toBe(false)
  })
})
