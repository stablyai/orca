import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { parseApprovalFromStatus } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { newPtyRecord } from '../lifecycle/new-pty-record'
import { appendNormalizedToTailBuffer } from '../output/tail/terminal-tail-buffer'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import { startupDialogPrompt } from '../output/startup-dialog-screen'
import { readFreshComposerHold } from './launched-agent-composer-readiness'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import { WaitBlockedChecks } from './wait-blocked-checks'

const RULE = '─'.repeat(50)

async function readCard(rows: readonly string[], cols = 80) {
  const emulator = new HeadlessEmulator({ cols, rows: Math.max(rows.length + 2, 25) })
  try {
    await emulator.write(rows.join('\r\n'))
    return startupDialogPrompt(emulator, 'claude')
  } finally {
    emulator.dispose()
  }
}

describe('Claude startup menu recognition and card aiming', () => {
  it('holds on the 2.1.358 single-server menu through fresh-composer readiness', async () => {
    const singleServer = [
      RULE,
      '  New MCP server found in this project: demo',
      '',
      '    Use this MCP server',
      '    Use this and all future MCP servers in this project',
      '  ❯ Continue without using this MCP server',
      '',
      '  enter to confirm · esc to reject'
    ]
    expect(readFreshComposerHold('', singleServer)).toBe('dialog')
    const card = await readCard(singleServer)
    expect(card?.aimed).toBe(true)
    expect(parseApprovalFromStatus(card?.prompt)?.options).toEqual([
      { label: 'Use this MCP server', send: '\x1b[A\x1b[A\r' },
      { label: 'Use this and all future MCP servers in this project', send: '\x1b[A\r' },
      { label: 'Continue without using this MCP server', send: '\r' }
    ])
  })

  it('stamps a 2.1.322 multi-server menu when the key row arrives in its own chunk', () => {
    const pty = newPtyRecord(
      { ptyId: 'pty-1', worktreeId: 'wt-1', connectionId: null, wslDistro: null },
      {},
      null
    )
    let observations = 0
    const checks = new WaitBlockedChecks({
      getPty: () => pty,
      getLeaves: () => [],
      recordPermissionObservation: () => {
        observations += 1
      }
    })
    const feed = (chunk: string, at: number) => {
      const normalized = normalizeTerminalChunk(chunk, pty.tailPendingAnsi)
      pty.tailPendingAnsi = normalized.pendingAnsi
      const tail = appendNormalizedToTailBuffer(
        pty.tailBuffer,
        pty.tailPartialLine,
        normalized.text,
        pty.tailRedrawCursor,
        normalized.hasVerticalControl
      )
      pty.tailBuffer = tail.lines
      pty.tailPartialLine = tail.partialLine
      pty.tailRedrawCursor = tail.redrawCursor
      pty.tailPreview = null
      checks.schedule('pty-1', normalized.text, at)
    }

    const body = [
      RULE,
      '  2 new MCP servers found in this project',
      '',
      '  ❯ [✔] scratch-echo',
      '    [✔] scratch-time',
      '       Enable selected',
      ''
    ].join('\r\n')
    feed(body, 1100)
    expect(pty.waitBlockedAt).toBeNull()

    feed(' Space to select · Esc to reject all', 1200)
    expect(pty.waitBlockedAt).toBe(1200)
    expect(observations).toBe(1)
  })

  it('aims 2.1.322 multi-server without a blank before the footer and Code Mode above only /feedback', async () => {
    const multi21322 = [
      RULE,
      '  2 new MCP servers found in this project',
      '',
      '  ❯ [✔] scratch-echo',
      '    [✔] scratch-time',
      '       Enable selected',
      ' Space to select · Esc to reject all'
    ]
    const multiCard = await readCard(multi21322, 100)
    expect(multiCard?.aimed).toBe(true)
    expect(parseApprovalFromStatus(multiCard?.prompt)?.options).toEqual([
      { label: 'Enable selected', send: '\x1b[B\x1b[B\r' },
      { label: 'Reject all', send: '\x1b' }
    ])

    const codeMode = [
      RULE,
      '  Code Mode (experimental)',
      '',
      '  ❯ No, start without it',
      '    Yes, turn on Code Mode',
      '',
      '  Tell us how it goes with /feedback',
      '',
      '  enter to confirm · esc to start without it'
    ]
    const codeModeCard = await readCard(codeMode)
    expect(codeModeCard?.aimed).toBe(true)
    expect(parseApprovalFromStatus(codeModeCard?.prompt)?.options).toEqual([
      { label: 'No, start without it', send: '\r' },
      { label: 'Yes, turn on Code Mode', send: '\x1b[B\r' }
    ])

    // Never search past an unrelated trailing paragraph for choices.
    const unrelatedTrailing = codeMode.map((row) =>
      row.includes('/feedback') ? '  Unrelated trailing paragraph' : row
    )
    const unaimed = await readCard(unrelatedTrailing)
    expect(unaimed?.aimed).toBe(false)
    expect(parseApprovalFromStatus(unaimed?.prompt)?.options).toEqual([])
  })

  it('recognises and aims a narrow menu whose heading scrolls past 12 lines and whose key row wraps', async () => {
    const narrowExternalImports = [
      '─'.repeat(34),
      '  Allow external CLAUDE.md file',
      '  imports?',
      '',
      ...Array.from({ length: 10 }, (_, i) => `  warning line ${i + 1}`),
      '',
      '  ❯ No, disable external imports',
      '    Yes, allow external imports',
      '',
      '  enter to confirm · esc to',
      '  disable'
    ]
    expect(detectTerminalWaitBlockedReason(narrowExternalImports.join('\n'))).toBe(
      'agent-startup-menu-prompt'
    )
    const card = await readCard(narrowExternalImports, 34)
    expect(card?.aimed).toBe(true)
    expect(parseApprovalFromStatus(card?.prompt)?.options).toEqual([
      { label: 'No, disable external imports', send: '\r' },
      { label: 'Yes, allow external imports', send: '\x1b[B\r' }
    ])
  })
})
