import { describe, expect, it } from 'vitest'
import { resolveWindowsForegroundIdentity } from './agent-process'

describe('resolveWindowsForegroundIdentity headless one-shot rejection', () => {
  it('rejects headless claude.exe --print instead of falling back to the basename under a shell', () => {
    const candidates = [
      { pid: 100, ppid: 1, name: 'cmd.exe', command: 'cmd.exe', depth: 0 },
      {
        pid: 200,
        ppid: 100,
        name: 'claude.exe',
        command: 'C:\\Users\\dev\\.local\\bin\\claude.exe --print summarize',
        depth: 1
      }
    ]

    expect(resolveWindowsForegroundIdentity(candidates, 'cmd.exe', undefined)).toEqual({
      processName: null
    })
  })

  it('rejects headless claude.exe --print on direct wrapper resolution too', () => {
    const candidates = [
      {
        pid: 200,
        ppid: 100,
        name: 'claude.exe',
        command: 'C:\\Users\\dev\\.local\\bin\\claude.exe -p "summarize"',
        depth: 0
      }
    ]

    expect(resolveWindowsForegroundIdentity(candidates, 'claude.exe', undefined)).toEqual({
      processName: null
    })
  })

  it('still recognizes interactive claude.exe and empty-command basename fallback', () => {
    expect(
      resolveWindowsForegroundIdentity(
        [
          { pid: 100, ppid: 1, name: 'cmd.exe', command: 'cmd.exe', depth: 0 },
          {
            pid: 200,
            ppid: 100,
            name: 'claude.exe',
            command: 'C:\\Users\\dev\\.local\\bin\\claude.exe --resume',
            depth: 1
          }
        ],
        'cmd.exe',
        undefined
      )
    ).toEqual({ processName: 'claude', processId: 200 })

    expect(
      resolveWindowsForegroundIdentity(
        [
          { pid: 100, ppid: 1, name: 'cmd.exe', command: 'cmd.exe', depth: 0 },
          { pid: 200, ppid: 100, name: 'claude.exe', command: '', depth: 1 }
        ],
        'cmd.exe',
        undefined
      )
    ).toEqual({ processName: 'claude', processId: 200 })
  })
})
