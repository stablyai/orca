import { describe, expect, it } from 'vitest'
import { parseLsofCwdHolders } from './perforce-copy-posix-folder-holders'

describe('parseLsofCwdHolders', () => {
  it('reports every process working in the copy, not just the first few', () => {
    const copy = '/Users/a/ws.wt/one'
    const shells = [101, 102, 103, 104, 105, 106, 107]
      .map((pid) => `p${pid}\nczsh\nfcwd\nn${copy}/Assets`)
      .join('\n')
    const stdout = [
      shells,
      // A sibling copy whose name starts with this one's.
      `p200\nczsh\nfcwd\nn${copy}0`,
      // A shell whose folder was deleted under it still holds the copy.
      `p300\ncbash\nfcwd\nn${copy} (deleted)`,
      `p400\ncFinder\nfcwd\nn/`
    ].join('\n')
    expect(parseLsofCwdHolders({ stdout, stderr: '' }, [copy])).toEqual([
      101, 102, 103, 104, 105, 106, 107, 300
    ])
  })

  it('refuses when lsof saw a process but could not read its cwd, unless the kernel hid it', () => {
    const copy = '/Users/a/ws.wt/one'
    const hidden = `p500\nccoreauthd\nfcwd\nncwd|rtd info error: Operation not permitted\np101\nczsh\nfcwd\nn${copy}`
    expect(parseLsofCwdHolders({ stdout: hidden, stderr: '' }, [copy])).toEqual([101])
    const failed = `p600\nczsh\nfcwd\nncwd|rtd info error: Invalid argument\np101\nczsh\nfcwd\nn${copy}`
    expect(() => parseLsofCwdHolders({ stdout: failed, stderr: '' }, [copy])).toThrow('process 600')
  })

  it('refuses when lsof skipped a process, but not over its mount table warnings', () => {
    const copy = '/Users/a/ws.wt/one'
    const stdout = `p101\nczsh\nfcwd\nn${copy}`
    const mounts = [
      'lsof: avoiding readlink(/): -b was specified.',
      'lsof: avoiding stat(/): -b was specified.',
      "lsof: WARNING: can't stat() apfs file system /",
      '      Output information may be incomplete.',
      '      assuming "dev=1000010" from mount table'
    ].join('\n')
    expect(parseLsofCwdHolders({ stdout, stderr: mounts }, [copy])).toEqual([101])
    const skipped = `${mounts}\nlsof: PID 700 information error: Cannot allocate memory\n`
    expect(() => parseLsofCwdHolders({ stdout, stderr: skipped }, [copy])).toThrow('process 700')
  })
})
