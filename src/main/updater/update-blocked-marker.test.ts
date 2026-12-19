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

  it('reads the UTF-16LE marker the installer writes, including non-ASCII paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-update-blocked-utf16-'))
    dirs.push(dir)
    const markerPath = join(dir, 'update-blocked.txt')
    writeFileSync(
      markerPath,
      '\uFEFFpid=9\r\nimage=C:\\Program Files\\Orca\\José.exe\r\n',
      'utf16le'
    )
    const record = vi.fn()

    expect(reportUpdateBlockedMarker(markerPath, record)).toBe(true)
    expect(record).toHaveBeenCalledWith(
      'update_blocked_by_process',
      {
        pid: 9,
        imagePath: 'C:\\Program Files\\Orca\\José.exe',
        imageName: 'José.exe'
      },
      expect.objectContaining({ level: 'warn' })
    )
  })

  it('reports once and clears the marker', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-update-blocked-'))
    dirs.push(dir)
    const markerPath = join(dir, 'update-blocked.txt')
    writeFileSync(markerPath, 'pid=7\nimage=C:\\Users\\Jane Doe\\Orca\\Orca.exe\n')
    const record = vi.fn()

    expect(reportUpdateBlockedMarker(markerPath, record)).toBe(true)
    expect(record).toHaveBeenCalledWith(
      'update_blocked_by_process',
      {
        pid: 7,
        imagePath: 'C:\\Users\\Jane Doe\\Orca\\Orca.exe',
        imageName: 'Orca.exe'
      },
      expect.objectContaining({ level: 'warn' })
    )
    expect(reportUpdateBlockedMarker(markerPath, record)).toBe(false)
    expect(record).toHaveBeenCalledTimes(1)
  })
})
