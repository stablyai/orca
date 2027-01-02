// Real-wiring invariant tests for iMessage outbound files (stubbed osascript + SQLite chat.db, no live sends).
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { sendLocalFiles } from '../local-connectors/outbound-files'
import { createIMessageBridge, type BridgeDeps } from './imessage-bridge'
import {
  safeOutboundFileName,
  sendSelfChatFile,
  sweepStaleOutboundFiles
} from './imessage-outbound-files'
import { DELIVERY_UNKNOWN, disconnect } from './imessage-state'
import { workerCommands } from './imessage-worker'
import { sendSelfChat } from './messages-sender'
import { fixture, start } from './self-chat.test-fixture'

type RunProcessInput = { program: string; args: string[]; input?: string; timeoutMs?: number }
type RunProcessResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  stderrTruncated: boolean
}

const runProcessMock = vi.fn<(opts: RunProcessInput) => Promise<RunProcessResult>>()
vi.mock('@orca/process-host', () => ({
  runProcess: (opts: RunProcessInput) => runProcessMock(opts)
}))
vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))

function parsePayload(input?: string): { text?: string; filePath?: string } {
  const parsed: unknown = JSON.parse(input ?? '{}')
  if (!parsed || typeof parsed !== 'object') {
    return {}
  }
  return {
    text: 'text' in parsed && typeof parsed.text === 'string' ? parsed.text : undefined,
    filePath:
      'filePath' in parsed && typeof parsed.filePath === 'string' ? parsed.filePath : undefined
  }
}

function makeStubSeam(): {
  messages: string[]
  seam: BridgeDeps['seam']
  journal: ConnectorReplyJournal
} {
  const messages: string[] = []
  let linked = false
  const seam: BridgeDeps['seam'] = {
    signal: new AbortController().signal,
    watch: () => () => {},
    replyTarget: () => null,
    linkedChat: () => (linked ? { worktreeId: 'ws-im', sessionId: 'sess-im' } : null),
    start: async (_h, key, _id, input) => {
      linked = true
      messages.push(input.prompt)
      return { conversation: key, initial: { outcome: 'accepted' } }
    },
    send: async (_h, _key, _id, input) => {
      messages.push(input.text)
      return { outcome: 'accepted' }
    },
    cancel: async () => ({ outcome: 'accepted' }),
    answer: async () => ({ outcome: 'accepted' })
  }
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async () => [],
    fillOutcomes: async () => false,
    sent: async () => {}
  }
  return { messages, seam, journal }
}

describe('iMessage outbound workspace files', () => {
  let workDir: string

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'imessage-out-work-'))
    runProcessMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(workDir, { recursive: true, force: true })
  })

  async function setupStack() {
    const { reader, add, addAttachment } = fixture()
    const messagesDir = dirname(reader.path)
    const outboundDir = join(messagesDir, '.orca-outbound')
    disconnect(reader.state, reader.connection, reader.target)
    let nowMs = start
    const commands = workerCommands(
      reader.state,
      reader.path,
      sendSelfChat,
      () => nowMs,
      sendSelfChatFile
    )
    const binding = (
      await commands({
        kind: 'open',
        setup: { ...reader.target, botId: 'bot-kestrel', address: 'self@example.test' }
      })
    ).binding!
    const account = `imessage:${binding.generation}`
    let bot = makeTestBot({ id: 'bot-kestrel', name: 'Kestrel' })
    const seamCtrl = makeStubSeam()
    const move = { now: false }
    const bridge = createIMessageBridge(binding, {
      bot: () => bot,
      turnsAway: () => move.now,
      host: () => ({}),
      seam: seamCtrl.seam,
      journal: () => seamCtrl.journal,
      call: (cmd) => commands(cmd),
      now: () => nowMs
    })
    add('Send the report', 1, nowMs)
    add('Send the report', 0, nowMs + 50)
    nowMs += 2_500
    await bridge.poll()
    return {
      reader,
      messagesDir,
      outboundDir,
      bridge,
      seamCtrl,
      move,
      add,
      addAttachment,
      setPaused: (paused: boolean) => {
        bot = { ...bot, paused }
      },
      now: () => nowMs,
      advance: (ms: number) => {
        nowMs += ms
      },
      send: (replyId: string, files: { path: string; name: string }[], text?: string) =>
        sendLocalFiles({
          runtime: {
            parts: {
              bots: {
                imessageHost: { bridge, repliesFilled: () => void bridge.drain() }
              }
            }
          },
          journal: seamCtrl.journal,
          paneKey: 'pane:im_test',
          replyId,
          target: {
            key: { source: 'imessage', externalId: account },
            place: 'your iMessage chat',
            turnId: 1
          },
          text,
          files
        })
    }
  }

  it('reads what came while its bot was being moved once the bot stays', async () => {
    const { bridge, seamCtrl, move, add, now, advance } = await setupStack()
    const before = seamCtrl.messages.length
    move.now = true
    add('Check the build', 1, now())
    add('Check the build', 0, now() + 50)
    advance(2_500)
    await bridge.poll()
    expect(seamCtrl.messages).toHaveLength(before)
    move.now = false
    await bridge.poll()
    expect(seamCtrl.messages).toHaveLength(before + 1)
  })

  it('confirms an outgoing file even when newer attachments fill the delivery query', async () => {
    const { reader, add, addAttachment } = fixture()
    const afterRowId = add('Before sending')
    const pdfPath = join(workDir, 'report.pdf')
    writeFileSync(pdfPath, '%PDF-1.4 body')

    vi.useFakeTimers()
    const enteredSend = Promise.withResolvers<void>()
    runProcessMock.mockImplementationOnce(async () => {
      addAttachment('report.pdf', { isSent: 1 })
      for (let index = 0; index < 6; index++) {
        addAttachment(`IMG_${index}.jpeg`)
      }
      addAttachment('Report.pdf', { error: 34 })
      addAttachment('report.pdf', { fromMe: 0, error: 34 })
      enteredSend.resolve()
      return {
        code: 0,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })

    const delivery = sendSelfChatFile(reader, afterRowId, pdfPath, 'report.pdf')
    await enteredSend.promise
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await delivery).toBeUndefined()
  })

  it('keeps staged copy until chat.db settles, cleans it up, preserves echo safety, and rechecks canSend mid-batch', async () => {
    const stack = await setupStack()
    const pdfA = join(workDir, 'a.pdf')
    const pdfB = join(workDir, 'b.pdf')
    writeFileSync(pdfA, '%PDF-1.4 a')
    writeFileSync(pdfB, '%PDF-1.4 b')

    let stagedPath = ''
    runProcessMock.mockImplementationOnce(async (opts) => {
      stagedPath = parsePayload(opts.input).filePath!
      expect(dirname(dirname(stagedPath))).toBe(stack.outboundDir)
      expect(readFileSync(stagedPath, 'utf8')).toBe('%PDF-1.4 a')
      // Only an exact transfer_name match should settle; another attachment must be ignored.
      stack.addAttachment('other-device.png', { fromMe: 1, at: stack.now(), isSent: 1 })
      // Staged copy must still exist while waiting on chat.db, then flip sent on next poll.
      setTimeout(() => {
        expect(existsSync(stagedPath)).toBe(true)
        stack.addAttachment('a.pdf', { fromMe: 1, at: stack.now(), isSent: 1, isDelivered: 1 })
        stack.addAttachment('a.pdf', { fromMe: 0, at: stack.now() + 50, isSent: 0, isDelivered: 1 })
      }, 30)
      return {
        code: 0,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })

    const res = await stack.send('rep_1', [{ path: pdfA, name: '../a.pdf' }])
    expect(res.files).toBe(1)
    expect(existsSync(dirname(stagedPath))).toBe(false)
    expect(readdirSync(stack.outboundDir)).toEqual(['.orca-owned'])

    // Reflected attachment never triggers a turn or 3-minute echo hold.
    stack.advance(2_500)
    await stack.bridge.poll()
    expect(stack.seamCtrl.messages).toHaveLength(1)

    // Pausing mid-batch stops subsequent files from being sent.
    runProcessMock.mockImplementationOnce(async (opts) => {
      const name = basename(parsePayload(opts.input).filePath!)
      stack.addAttachment(name, { fromMe: 1, at: stack.now(), isSent: 1 })
      stack.setPaused(true)
      return {
        code: 0,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })
    await expect(
      stack.send('rep_pause', [
        { path: pdfA, name: 'a.pdf' },
        { path: pdfB, name: 'b.pdf' }
      ])
    ).rejects.toMatchObject({ code: 'connector_unavailable' })
    expect(runProcessMock).toHaveBeenCalledTimes(2)
    stack.bridge.stop()
  })

  it('distinguishes Not Delivered, pending timeout, and post-marker unknown without retrying unknown sends', async () => {
    const stack = await setupStack()
    const pdfPath = join(workDir, 'report.pdf')
    writeFileSync(pdfPath, '%PDF-1.4 body')

    // Not Delivered (error=34, transfer_state=6): rolls back attempt & deletes staged copy.
    let failedStagedDir = ''
    runProcessMock.mockImplementationOnce(async (opts) => {
      const fp = parsePayload(opts.input).filePath!
      failedStagedDir = dirname(fp)
      stack.addAttachment(basename(fp), { fromMe: 1, isSent: 0, error: 34, transferState: 6 })
      return {
        code: 0,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })
    await expect(
      stack.send('rep_nd', [{ path: pdfPath, name: 'report.pdf' }])
    ).rejects.toMatchObject({
      code: 'connector_refused'
    })
    expect(existsSync(failedStagedDir)).toBe(false)
    expect(stack.reader.state.prepare('SELECT count(*) AS n FROM attempt').get()?.n).toBe(0)

    // Pending past wait window: reports unknown, keeps staged copy & attempt row, does not pause.
    vi.useFakeTimers()
    let pendingPath = ''
    const enteredSend = Promise.withResolvers<void>()
    runProcessMock.mockImplementationOnce(async (opts) => {
      pendingPath = parsePayload(opts.input).filePath!
      stack.addAttachment(basename(pendingPath), {
        fromMe: 1,
        isSent: 0,
        error: 0,
        transferState: 5
      })
      enteredSend.resolve()
      return {
        code: 0,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })
    const pendingCaught = stack
      .send('rep_slow', [{ path: pdfPath, name: 'report.pdf' }])
      .catch((err: unknown) => err)
    await enteredSend.promise
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await pendingCaught).toMatchObject({ code: 'connector_post_unknown' })
    expect(existsSync(pendingPath)).toBe(true)
    expect(stack.reader.state.prepare('SELECT paused FROM checkpoint').get()?.paused).toBe(0)
    vi.useRealTimers()

    // Retrying the same uncertain replyId neither resends nor falsely reports posted.
    const callsBeforeRetry = runProcessMock.mock.calls.length
    await expect(
      stack.send('rep_slow', [{ path: pdfPath, name: 'report.pdf' }])
    ).rejects.toMatchObject({ code: 'connector_post_unknown' })
    expect(runProcessMock.mock.calls.length).toBe(callsBeforeRetry)

    // Post-marker failure pauses DELIVERY_UNKNOWN and leaves staged copy for stale sweep.
    stack.advance(2_500)
    let unknownPath = ''
    runProcessMock.mockImplementationOnce(async (opts) => {
      unknownPath = parsePayload(opts.input).filePath!
      return {
        code: 1,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })
    await expect(
      stack.send('rep_unk', [{ path: pdfPath, name: 'report.pdf' }])
    ).rejects.toMatchObject({
      code: 'connector_post_unknown'
    })
    expect(existsSync(unknownPath)).toBe(true)
    expect(stack.reader.state.prepare('SELECT paused FROM checkpoint').get()?.paused).toBe(
      DELIVERY_UNKNOWN
    )
    stack.bridge.stop()
  })

  it('sanitizes filenames and sweeps only old UUID dirs inside an owned outbound root', async () => {
    expect(safeOutboundFileName('../..//.env\0name.txt')).toBe('env_name.txt')
    expect(safeOutboundFileName('...')).toBe('file')

    const oldTime = new Date(Date.now() - 20 * 60_000)
    // 1. Unowned directory (missing .orca-owned) must not be touched.
    const unownedMessages = join(workDir, 'unowned-messages')
    const unownedUuid = join(unownedMessages, '.orca-outbound', randomUUID())
    mkdirSync(unownedUuid, { recursive: true })
    utimesSync(unownedUuid, oldTime, oldTime)
    await sweepStaleOutboundFiles(unownedMessages)
    expect(existsSync(unownedUuid)).toBe(true)

    // 2. Owned directory removes only stale UUID folders; keeps fresh UUIDs and non-UUID entries.
    const ownedMessages = join(workDir, 'owned-messages')
    const root = join(ownedMessages, '.orca-outbound')
    const oldUuid = join(root, randomUUID())
    const freshUuid = join(root, randomUUID())
    const nonUuid = join(root, 'keep-me')
    mkdirSync(oldUuid, { recursive: true })
    mkdirSync(freshUuid, { recursive: true })
    mkdirSync(nonUuid, { recursive: true })
    writeFileSync(join(root, '.orca-owned'), '')
    utimesSync(oldUuid, oldTime, oldTime)
    utimesSync(nonUuid, oldTime, oldTime)
    await sweepStaleOutboundFiles(ownedMessages)
    expect(existsSync(oldUuid)).toBe(false)
    expect(existsSync(freshUuid)).toBe(true)
    expect(existsSync(nonUuid)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'never traverses or cleans a symlinked outbound root',
    async () => {
      const oldTime = new Date(Date.now() - 20 * 60_000)
      const victimDir = join(workDir, 'victim')
      const victimUuid = join(victimDir, randomUUID())
      mkdirSync(victimUuid, { recursive: true })
      writeFileSync(join(victimDir, '.orca-owned'), '')
      utimesSync(victimUuid, oldTime, oldTime)
      const symMessages = join(workDir, 'sym-messages')
      mkdirSync(symMessages)
      symlinkSync(victimDir, join(symMessages, '.orca-outbound'))
      await sweepStaleOutboundFiles(symMessages)
      expect(existsSync(victimUuid)).toBe(true)
    }
  )
})
