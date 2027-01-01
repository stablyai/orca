import { describe, expect, it } from 'vitest'
import {
  extractContainedWindowsRelativePath,
  normalizeWindowsCanonicalPath,
  readWindowsRootPinnedBatch
} from './worktree-windows-pinned-reader'

describe('normalizeWindowsCanonicalPath', () => {
  it('normalizes drive, extended-length, and UNC canonical paths while rejecting unsafe namespaces', () => {
    expect(normalizeWindowsCanonicalPath('\\\\?\\C:\\Repo\\src\\audio.ts')).toBe(
      'C:\\Repo\\src\\audio.ts'
    )
    expect(normalizeWindowsCanonicalPath('\\\\?\\UNC\\Server\\Share\\wt\\src\\audio.ts')).toBe(
      '\\\\Server\\Share\\wt\\src\\audio.ts'
    )
    expect(normalizeWindowsCanonicalPath('C:/Repo//src/audio.ts')).toBe('C:\\Repo\\src\\audio.ts')
    expect(normalizeWindowsCanonicalPath('\\\\?\\Volume{1234-5678}\\src\\audio.ts')).toBeNull()
    expect(normalizeWindowsCanonicalPath('\\\\.\\PhysicalDrive0')).toBeNull()
    expect(normalizeWindowsCanonicalPath('C:\\Repo\\..\\outside\\a.ts')).toBeNull()
    expect(normalizeWindowsCanonicalPath('C:\\Repo\\src\\audio.ts:ads')).toBeNull()
    expect(normalizeWindowsCanonicalPath('relative\\audio.ts')).toBeNull()
  })
})

describe('extractContainedWindowsRelativePath', () => {
  it('accepts contained drive and UNC paths case-insensitively and rejects sibling prefixes, escapes, and sensitive files', () => {
    expect(extractContainedWindowsRelativePath('\\\\?\\c:\\REPO\\Src\\Audio.ts', 'C:\\repo')).toBe(
      'Src/Audio.ts'
    )
    expect(
      extractContainedWindowsRelativePath(
        '\\\\?\\UNC\\Fileserver\\Code\\wt\\src\\index.ts',
        '\\\\fileserver\\code\\wt'
      )
    ).toBe('src/index.ts')
    expect(
      extractContainedWindowsRelativePath('\\\\?\\C:\\repo-other\\src\\a.ts', 'C:\\repo')
    ).toBeNull()
    expect(extractContainedWindowsRelativePath('\\\\?\\C:\\repo', 'C:\\repo')).toBeNull()
    expect(
      extractContainedWindowsRelativePath('\\\\?\\C:\\outside\\secret.ts', 'C:\\repo')
    ).toBeNull()
    expect(extractContainedWindowsRelativePath('\\\\?\\C:\\repo\\.env', 'C:\\repo')).toBeNull()
    expect(
      extractContainedWindowsRelativePath('\\\\?\\C:\\repo\\certs\\private.key', 'C:\\repo')
    ).toBeNull()
    expect(
      extractContainedWindowsRelativePath('\\\\?\\C:\\repo\\.git\\config', 'C:\\repo')
    ).toBeNull()
    expect(
      extractContainedWindowsRelativePath('\\\\?\\Volume{abcd}\\repo\\a.ts', 'C:\\repo')
    ).toBeNull()
  })
})

describe('readWindowsRootPinnedBatch', () => {
  it('returns decoded UTF-8 for verified contained handles and rejects escaped, sensitive, binary, and reparse entries', async () => {
    const encoder = new TextEncoder()
    const results = await readWindowsRootPinnedBatch(
      'C:\\repo',
      [
        'C:\\repo\\src\\valid.ts',
        'C:\\repo\\src\\junction_escape.ts',
        'C:\\repo\\src\\sibling_escape.ts',
        'C:\\repo\\src\\env_redirect.ts',
        'C:\\repo\\src\\binary.ts',
        'C:\\repo\\src\\reparse_leaf.ts'
      ],
      4096,
      {
        loadSecurity: async () => ({
          addon: {
            hasNativeExport: (name) => name === 'readVerifiedRegularFilesAsync',
            readVerifiedRegularFilesAsync: async () => [
              {
                finalPath: '\\\\?\\c:\\REPO\\src\\valid.ts',
                data: encoder.encode('export const ContainedWinSymbol = 1\n')
              },
              {
                finalPath: '\\\\?\\C:\\outside\\stolen.ts',
                data: encoder.encode('export const EscapedWinSymbol = 1\n')
              },
              {
                finalPath: '\\\\?\\C:\\repo-other\\src\\a.ts',
                data: encoder.encode('export const SiblingWinSymbol = 1\n')
              },
              {
                finalPath: '\\\\?\\C:\\repo\\.env',
                data: encoder.encode('SECRET_TOKEN=leaked\n')
              },
              {
                finalPath: '\\\\?\\C:\\repo\\src\\binary.ts',
                data: new Uint8Array([0x61, 0x00, 0x62])
              },
              null
            ]
          }
        })
      }
    )

    expect(results).toEqual(['export const ContainedWinSymbol = 1\n', null, null, null, null, null])
  })

  it('normalizes WSL drive-mount UNC roots and target paths to their Windows drive path', async () => {
    const seenPaths: string[] = []
    const results = await readWindowsRootPinnedBatch(
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\repo',
      ['\\\\wsl.localhost\\Ubuntu\\mnt\\c\\repo\\src\\app.ts'],
      4096,
      {
        loadSecurity: async () => ({
          addon: {
            hasNativeExport: () => true,
            readVerifiedRegularFilesAsync: async (paths) => {
              seenPaths.push(...paths)
              return [
                {
                  finalPath: '\\\\?\\C:\\repo\\src\\app.ts',
                  data: new TextEncoder().encode('export const WslDriveSymbol = 1\n')
                }
              ]
            }
          }
        })
      }
    )

    expect(seenPaths).toEqual(['C:\\repo\\src\\app.ts'])
    expect(results).toEqual(['export const WslDriveSymbol = 1\n'])
  })

  it('fails closed when the native addon fails to load, lacks the export, throws, or returns mismatched counts', async () => {
    expect(
      await readWindowsRootPinnedBatch('C:\\repo', ['C:\\repo\\src\\a.ts'], 4096, {
        loadSecurity: async () => ({ error: 'addon unavailable' })
      })
    ).toEqual([null])

    expect(
      await readWindowsRootPinnedBatch('C:\\repo', ['C:\\repo\\src\\a.ts'], 4096, {
        loadSecurity: async () => ({
          addon: {
            hasNativeExport: () => false,
            readVerifiedRegularFilesAsync: async () => [
              { finalPath: '\\\\?\\C:\\repo\\src\\a.ts', data: new Uint8Array([65]) }
            ]
          }
        })
      })
    ).toEqual([null])

    expect(
      await readWindowsRootPinnedBatch('C:\\repo', ['C:\\repo\\src\\a.ts'], 4096, {
        loadSecurity: async () => ({
          addon: {
            hasNativeExport: () => true,
            readVerifiedRegularFilesAsync: async () => {
              throw new Error('Win32 error')
            }
          }
        })
      })
    ).toEqual([null])

    expect(
      await readWindowsRootPinnedBatch(
        'C:\\repo',
        ['C:\\repo\\src\\a.ts', 'C:\\repo\\src\\b.ts'],
        4096,
        {
          loadSecurity: async () => ({
            addon: {
              hasNativeExport: () => true,
              readVerifiedRegularFilesAsync: async () => [
                { finalPath: '\\\\?\\C:\\repo\\src\\a.ts', data: new Uint8Array([65]) }
              ]
            }
          })
        }
      )
    ).toEqual([null, null])
  })
})
