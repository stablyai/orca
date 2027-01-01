import { describe, expect, it } from 'vitest'
import { assertDriveReadFlags } from './google-files'

describe('assertDriveReadFlags', () => {
  it('refuses --download <file> combined with --offset', () => {
    expect(() =>
      assertDriveReadFlags(
        new Map<string, string | boolean>([
          ['download', '1AbCxyz'],
          ['offset', '20000']
        ])
      )
    ).toThrow('--offset only applies when reading text and cannot be combined with --download.')
  })

  it('refuses bare --download combined with --offset', () => {
    expect(() =>
      assertDriveReadFlags(
        new Map<string, string | boolean>([
          ['ref', '1AbCxyz'],
          ['download', true],
          ['offset', '0']
        ])
      )
    ).toThrow('--offset only applies when reading text and cannot be combined with --download.')
  })

  it('allows --download with --out and --account', () => {
    expect(() =>
      assertDriveReadFlags(
        new Map<string, string | boolean>([
          ['download', '1AbCxyz'],
          ['out', 'report.pdf'],
          ['account', 'work@example.com']
        ])
      )
    ).not.toThrow()
  })

  it('allows --offset without --download', () => {
    expect(() =>
      assertDriveReadFlags(
        new Map<string, string | boolean>([
          ['ref', '1AbCxyz'],
          ['offset', '20000']
        ])
      )
    ).not.toThrow()
  })
})
