import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  parseUpdateBlockedMarker,
  reportUpdateBlockedMarker,
  updateBlockedMarkerPath
} from './update-blocked-marker'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('update blocked marker', () => {
  it('parses pid and image, tolerating junk lines', () => {
    expect(parseUpdateBlockedMarker('noise\npid=4242\nimage=C:\\Apps\\Orca\\Orca.exe\n')).toEqual({
      pid: 4242,
      image: 'C:\\Apps\\Orca\\Orca.exe'
    })
    expect(parseUpdateBlockedMarker('pid=nope\nimage=\n')).toEqual({ pid: undefined })
    expect(parseUpdateBlockedMarker('')).toEqual({ pid: undefined })
  })

  it('resolves the marker under LOCALAPPDATA\\Orca', () => {
    expect(updateBlockedMarkerPath({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' })).toBe(
      join('C:\\Users\\u\\AppData\\Local', 'Orca', 'update-blocked.txt')
    )
    expect(updateBlockedMarkerPath({})).toBeUndefined()
  })

  it('reports once and clears the marker', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-update-blocked-'))
    dirs.push(dir)
    const markerPath = join(dir, 'update-blocked.txt')
    writeFileSync(markerPath, 'pid=7\nimage=C:\\Orca\\Orca.exe\n')
    const record = vi.fn()

    expect(reportUpdateBlockedMarker(markerPath, record)).toBe(true)
    expect(record).toHaveBeenCalledWith(
      'update_blocked_by_process',
      { pid: 7, image: 'C:\\Orca\\Orca.exe' },
      expect.objectContaining({ level: 'warn' })
    )
    expect(reportUpdateBlockedMarker(markerPath, record)).toBe(false)
    expect(record).toHaveBeenCalledTimes(1)
  })
})
