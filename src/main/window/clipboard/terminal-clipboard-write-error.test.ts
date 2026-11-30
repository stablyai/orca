import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, clipboard: {} }))

import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../shared/clipboard/clipboard-text'
import { readTerminalClipboardWriteFailureReason } from '../../../shared/clipboard/terminal-clipboard-write-failure'
import { createClipboardTextWriteVerifier, waitOrAbort } from './clipboard-text-write-verify'
import { ClipboardPublisherBusyError, createClipboardPublisher } from './clipboard-text-publisher'
import {
  createTerminalClipboardWriteErrorReporter,
  publishTerminalClipboardText
} from './terminal-clipboard-write-error'

function fakeClipboard(options: { competingWrite?: string; visibleAfterWait?: boolean } = {}) {
  const clipboard: { value: string; hidden: string | null } = { value: 'before', hidden: null }
  return {
    clipboard,
    deps: {
      writeText: (text: string) => {
        if (options.visibleAfterWait) {
          clipboard.hidden = text
        } else {
          clipboard.value = text
        }
        if (options.competingWrite !== undefined) {
          clipboard.value = options.competingWrite
        }
      },
      readText: () => clipboard.value,
      // Only the 50 ms re-check elapses here; the 1 s read-back limit never fires.
      wait: (ms: number) => {
        if (ms >= 1000) {
          return new Promise<void>(() => {})
        }
        if (clipboard.hidden !== null) {
          clipboard.value = clipboard.hidden
          clipboard.hidden = null
        }
        return Promise.resolve()
      }
    }
  }
}

const reporter = () =>
  createTerminalClipboardWriteErrorReporter({ now: () => 0, platform: 'linux', log: () => {} })

async function reasonFor(write: () => Promise<void>): Promise<string> {
  const toRendererError = reporter()
  try {
    await write()
    return 'ok'
  } catch (error) {
    // What the renderer sees: Electron wraps the main-process message.
    const crossed = new Error(
      `Error invoking remote method 'clipboard:writeTerminalText': Error: ${toRendererError(error).message}`
    )
    return readTerminalClipboardWriteFailureReason(crossed)
  }
}

describe('terminal clipboard write verification', () => {
  it('trusts a completed write on macOS and Linux even when a read-back would differ', async () => {
    const { clipboard, deps } = fakeClipboard({ competingWrite: 'newer copy' })
    const verify = createClipboardTextWriteVerifier({ ...deps, platform: 'darwin' })
    expect(await reasonFor(() => verify('text'))).toBe('ok')
    expect(clipboard.value).toBe('newer copy')
  })

  it('on Windows reports unconfirmed and never overwrites what another writer put there', async () => {
    const { clipboard, deps } = fakeClipboard({ competingWrite: 'newer copy' })
    const verify = createClipboardTextWriteVerifier({ ...deps, platform: 'win32' })
    expect(await reasonFor(() => verify('text'))).toBe('unconfirmed')
    expect(clipboard.value).toBe('newer copy')
  })

  it('on Windows accepts a write that becomes visible on the single re-read', async () => {
    const { clipboard, deps } = fakeClipboard({ visibleAfterWait: true })
    const verify = createClipboardTextWriteVerifier({ ...deps, platform: 'win32' })
    expect(await reasonFor(() => verify('text'))).toBe('ok')
    expect(clipboard.value).toBe('text')
  })

  it('treats a throwing Windows read-back as unconfirmed', async () => {
    const verify = createClipboardTextWriteVerifier({
      platform: 'win32',
      writeText: () => {},
      readText: () => {
        throw new Error('OpenClipboard failed')
      },
      wait: async () => {}
    })
    expect(await reasonFor(() => verify('text'))).toBe('unconfirmed')
  })

  it('leaves no read-back timer pending once the read answers', async () => {
    vi.useFakeTimers()
    try {
      const verify = createClipboardTextWriteVerifier({
        platform: 'win32',
        writeText: () => {},
        readText: () => 'text',
        wait: waitOrAbort
      })
      expect(await reasonFor(() => verify('text'))).toBe('ok')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up on a Windows read-back that never returns instead of stalling the queue', async () => {
    const verify = createClipboardTextWriteVerifier({
      platform: 'win32',
      writeText: () => {},
      readText: () => new Promise<string>(() => {}),
      wait: async () => {}
    })
    expect(await reasonFor(() => verify('text'))).toBe('unconfirmed')
  })
})

describe('terminal clipboard write errors crossing IPC', () => {
  it('forwards only the vetted token, never native details', () => {
    const native = new Error('Clipboard native write failed', {
      cause: new Error('C:\\Users\\me\\secret path')
    })
    const crossed = reporter()(native)
    expect(crossed.message).toBe('Terminal clipboard write failed [reason=native]')
    expect(crossed.cause).toBeUndefined()
  })

  it('maps each source error to its reason', async () => {
    const busy = createClipboardPublisher({
      isWayland: () => false,
      helperPath: () => '',
      run: () => Promise.reject(new Error('unused')),
      clearCache: () => {},
      write: () => new Promise<void>(() => {}),
      validate: async (text) => text
    })
    const queued = Array.from({ length: 32 }, () => busy.publishText('x'))
    expect(queued).toHaveLength(32)
    await expect(busy.publishText('x')).rejects.toBeInstanceOf(ClipboardPublisherBusyError)

    expect(await reasonFor(() => busy.publishText('x'))).toBe('busy')
    expect(await reasonFor(() => Promise.reject(new Error('Wayland clipboard write failed')))).toBe(
      'wayland'
    )
    expect(
      await reasonFor(() => Promise.reject(new Error(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR)))
    ).toBe('too-large')
    expect(await reasonFor(() => Promise.reject(new Error('anything else')))).toBe('unknown')
  })

  it('logs only vetted fields, never a path from the error or its native cause', () => {
    const logged: unknown[] = []
    const report = createTerminalClipboardWriteErrorReporter({
      now: () => 0,
      platform: 'linux',
      log: (_message, details) => logged.push(details)
    })
    const native = Object.assign(
      new Error("EACCES: permission denied, open '/home/alice/.config/Orca/clipboard-publisher'"),
      { code: 'EACCES' }
    )
    report(new Error('Wayland clipboard write failed /home/alice/x', { cause: native }))
    const text = JSON.stringify(logged)
    expect(text).not.toContain('/home/alice')
    expect(text).not.toContain('permission denied')
    expect(logged).toEqual([
      {
        reason: 'unknown',
        suppressed: 0,
        platform: 'linux',
        errorName: 'Error',
        causeName: 'Error',
        causeCode: 'EACCES'
      }
    ])
  })

  it('keeps the input validation message for non-string text', async () => {
    await expect(publishTerminalClipboardText(42)).rejects.toThrow(
      'Clipboard text must be a string'
    )
  })

  it('reads unknown for messages outside the closed token set', () => {
    expect(
      readTerminalClipboardWriteFailureReason(
        new Error('Terminal clipboard write failed [reason=rm -rf]')
      )
    ).toBe('unknown')
    expect(readTerminalClipboardWriteFailureReason('[reason=busy]')).toBe('unknown')
    expect(readTerminalClipboardWriteFailureReason(undefined)).toBe('unknown')
  })
})
