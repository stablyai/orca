// Real-wiring tests for iMessage outbound files: sendLocalFiles -> bridge -> worker -> staging -> stubbed osascript + SQLite chat.db.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import { createStubSeam } from '../external-conversations/__tests__/conformance/stub-seam'
import { sendLocalFiles } from '../local-connectors/outbound-files'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import { createIMessageBridge } from './imessage-bridge'
import {
  safeOutboundFileName,
  sendSelfChatFile,
  sweepStaleOutboundFiles
} from './imessage-outbound-files'
import { DELIVERY_UNKNOWN, disconnect } from './imessage-state'
import { workerCommands } from './imessage-worker'
import { sendSelfChat } from './messages-sender'
import { fixture, start } from './self-chat.test-fixture'

type RunProcessInput = {
  program: string
  args: string[]
  input?: string
  timeoutMs?: number
}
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

const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de',
  'hex'
)

function parsePayload(input?: string): { text?: string; filePath?: string } {
  const parsed: unknown = JSON.parse(input ?? '{}')
  if (!parsed || typeof parsed !== 'object') {
    return {}
  }
  const text = 'text' in parsed && typeof parsed.text === 'string' ? parsed.text : undefined
  const filePath =
    'filePath' in parsed && typeof parsed.filePath === 'string' ? parsed.filePath : undefined
  return { text, filePath }
}

describe('iMessage outbound workspace files', () => {
  let workDir: string
  let outboundDir: string

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'imessage-out-work-'))
    outboundDir = join(workDir, '.orca-outbound')
    runProcessMock.mockReset()
  })

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true })
  })

  async function setupStack() {
    const { reader, add, addAttachment } = fixture()
    disconnect(reader.state, reader.connection, reader.target)
    let nowMs = start
    const commands = workerCommands(reader.state, reader.path, sendSelfChat, () => nowMs, {
      send: (target, sourcePath, displayName) =>
        sendSelfChatFile(target, sourcePath, displayName, outboundDir),
      waitMs: 40,
      pollMs: 5
    })
    const opened = await commands({
      kind: 'open',
      setup: { ...reader.target, botId: 'bot-kestrel', address: 'self@example.test' }
    })
    const binding = opened.binding!
    const account = `imessage:${binding.generation}`
    const bot = makeTestBot({ id: 'bot-kestrel', name: 'Kestrel' })
    const seamCtrl = createStubSeam('imessage', () => nowMs)
    const bridge = createIMessageBridge(binding, {
      bot: () => bot,
      host: () => ({}),
      seam: seamCtrl.seam,
      journal: () => seamCtrl.journal,
      call: (cmd) => commands(cmd),
      now: () => nowMs,
      wait: async (ms) => {
        nowMs += ms
      }
    })
    // Establish linked conversation via one inbound owner message.
    add('Send the report', 1, nowMs)
    add('Send the report', 0, nowMs + 50)
    nowMs += 2_500
    await bridge.poll()
    return {
      reader,
      account,
      bridge,
      seamCtrl,
      add,
      addAttachment,
      now: () => nowMs,
      advance: (ms: number) => {
        nowMs += ms
      },
      send: (replyId: string, files: { path: string; name: string }[], text?: string) =>
        sendLocalFiles({
          runtime: {
            imessageHost: {
              bridge,
              repliesFilled: () => void bridge.drain()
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

  it('stages under outbound dir with 30s timeout, deletes copy after send, and keeps echo safety', async () => {
    const stack = await setupStack()
    const chartPath = join(workDir, 'chart.png')
    const pdfPath = join(workDir, 'summary.pdf')
    writeFileSync(chartPath, PNG_BYTES)
    writeFileSync(pdfPath, '%PDF-1.4 sample')

    const seenCalls: {
      timeoutMs?: number
      text?: string
      filePath?: string
      stagedContent?: Buffer
    }[] = []
    runProcessMock.mockImplementation(async (opts) => {
      const payload = parsePayload(opts.input)
      if (payload.filePath) {
        expect(dirname(dirname(payload.filePath))).toBe(outboundDir)
        expect(statSync(payload.filePath).mode & 0o777).toBe(0o600)
        seenCalls.push({
          timeoutMs: opts.timeoutMs,
          filePath: payload.filePath,
          stagedContent: readFileSync(payload.filePath)
        })
        const name = basename(payload.filePath)
        stack.addAttachment(name, { fromMe: 1, at: stack.now(), isSent: 1, isDelivered: 1 })
        stack.addAttachment(name, { fromMe: 0, at: stack.now() + 50, isSent: 0, isDelivered: 1 })
      } else if (payload.text) {
        seenCalls.push({ timeoutMs: opts.timeoutMs, text: payload.text })
        stack.add(payload.text, 1, stack.now())
        stack.add(payload.text, 0, stack.now() + 50)
      }
      return {
        code: 0,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })

    const res = await stack.send(
      'rep_1',
      [
        { path: chartPath, name: '../chart.png' },
        { path: pdfPath, name: 'summary.pdf' }
      ],
      'Here are both files.'
    )
    expect(res).toEqual({
      status: 'posted',
      place: 'your iMessage chat',
      local: true,
      files: 2,
      posts: 2
    })

    // Text used 15s timeout first; both files used 30s timeout with sanitized basenames and matching bytes.
    expect(seenCalls).toHaveLength(3)
    expect(seenCalls[0]?.timeoutMs).toBe(15_000)
    expect(seenCalls[0]?.text).toContain('Here are both files.')
    expect(seenCalls[1]?.timeoutMs).toBe(30_000)
    expect(basename(seenCalls[1]!.filePath!)).toBe('chart.png')
    expect(seenCalls[1]?.stagedContent).toEqual(PNG_BYTES)
    expect(seenCalls[2]?.timeoutMs).toBe(30_000)
    expect(basename(seenCalls[2]!.filePath!)).toBe('summary.pdf')

    // Short-lived staged directories were deleted immediately after each osascript call.
    expect(readdirSync(outboundDir)).toEqual([])

    // Reflected attachment rows never trigger an inbound turn or echo-in-flight deferral.
    stack.advance(2_500)
    await stack.bridge.poll()
    expect(stack.seamCtrl.messages).toHaveLength(1)
    expect(stack.reader.state.prepare('SELECT paused FROM checkpoint').get()?.paused).toBe(0)

    // Re-sending the same file after the 2s pacing window succeeds (not blocked for 3m).
    const repeat = await stack.send('rep_2', [{ path: pdfPath, name: 'summary.pdf' }])
    expect(repeat.files).toBe(1)
    stack.bridge.stop()
    stack.seamCtrl.dispose()
  })

  it('tells Not Delivered vs pending vs post-marker crash and reuses exact refusal copy', async () => {
    const stack = await setupStack()
    const pdfPath = join(workDir, 'report.pdf')
    writeFileSync(pdfPath, '%PDF-1.4 body')

    // 1. osascript exits 0, but chat.db records error=34, transfer_state=6 (red Not Delivered).
    runProcessMock.mockImplementationOnce(async (opts) => {
      const { filePath } = parsePayload(opts.input)
      stack.addAttachment(basename(filePath!), {
        fromMe: 1,
        isSent: 0,
        error: 34,
        transferState: 6
      })
      return {
        code: 0,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })
    await expect(stack.send('rep_fail', [{ path: pdfPath, name: 'report.pdf' }])).rejects.toThrow(
      new ConnectorActError('connector_refused', 'iMessage refused report.pdf. Nothing was posted.')
    )
    // Attempt was rolled back and connection stays unpaused.
    expect(stack.reader.state.prepare('SELECT count(*) AS n FROM attempt').get()?.n).toBe(0)
    expect(stack.reader.state.prepare('SELECT paused FROM checkpoint').get()?.paused).toBe(0)

    // 2. Text succeeds, then file hits Not Delivered -> names already-posted text.
    runProcessMock
      .mockImplementationOnce(async (opts) => {
        const { text } = parsePayload(opts.input)
        stack.add(text!, 1)
        stack.add(text!, 0)
        return {
          code: 0,
          stdout: '',
          stderr: 'ORCA_SEND_STARTED',
          timedOut: false,
          stderrTruncated: false
        }
      })
      .mockImplementationOnce(async (opts) => {
        const { filePath } = parsePayload(opts.input)
        stack.addAttachment(basename(filePath!), {
          fromMe: 1,
          isSent: 0,
          error: 34,
          transferState: 6
        })
        return {
          code: 0,
          stdout: '',
          stderr: 'ORCA_SEND_STARTED',
          timedOut: false,
          stderrTruncated: false
        }
      })
    await expect(
      stack.send('rep_partial', [{ path: pdfPath, name: 'report.pdf' }], 'Opening words')
    ).rejects.toThrow(
      new ConnectorActError(
        'connector_refused',
        'iMessage refused report.pdf. Already posted: the text; send only the rest.'
      )
    )

    // 3. chat.db stays pending (is_sent=0, error=0) past waitMs -> unknown_outcome without pausing connector.
    stack.advance(2_500)
    runProcessMock.mockImplementationOnce(async (opts) => {
      const { filePath } = parsePayload(opts.input)
      stack.addAttachment(basename(filePath!), { fromMe: 1, isSent: 0, error: 0, transferState: 5 })
      return {
        code: 0,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: false,
        stderrTruncated: false
      }
    })
    await expect(stack.send('rep_slow', [{ path: pdfPath, name: 'report.pdf' }])).rejects.toThrow(
      new ConnectorActError(
        'connector_post_unknown',
        "iMessage didn't finish answering while sending report.pdf, so it may have been sent. Check the chat before trying again."
      )
    )
    expect(stack.reader.state.prepare('SELECT paused FROM checkpoint').get()?.paused).toBe(0)

    // 4. Pre-marker TCC denial (-1743) -> permission refusal copy.
    stack.advance(2_500)
    runProcessMock.mockResolvedValueOnce({
      code: 1,
      stdout: '',
      stderr: 'Not authorized to send Apple events to Messages. (-1743)',
      timedOut: false,
      stderrTruncated: false
    })
    await expect(stack.send('rep_perm', [{ path: pdfPath, name: 'report.pdf' }])).rejects.toThrow(
      new ConnectorActError(
        'connector_refused',
        "iMessage refused report.pdf: ask your owner to check the app's file permissions in iMessage. Nothing was posted."
      )
    )

    // 5. Post-marker osascript timeout -> keeps staged dir for stale sweep, pauses DELIVERY_UNKNOWN.
    stack.advance(2_500)
    let timedOutPath = ''
    runProcessMock.mockImplementationOnce(async (opts) => {
      timedOutPath = parsePayload(opts.input).filePath!
      return {
        code: null,
        stdout: '',
        stderr: 'ORCA_SEND_STARTED',
        timedOut: true,
        stderrTruncated: false
      }
    })
    await expect(
      stack.send('rep_timeout', [{ path: pdfPath, name: 'report.pdf' }])
    ).rejects.toThrow(
      new ConnectorActError(
        'connector_post_unknown',
        "iMessage didn't finish answering while sending report.pdf, so it may have been sent. Check the chat before trying again."
      )
    )
    expect(existsSync(timedOutPath)).toBe(true)
    expect(stack.reader.state.prepare('SELECT paused FROM checkpoint').get()?.paused).toBe(
      DELIVERY_UNKNOWN
    )

    // 6. Over-50 MB limit rejected upfront before touching Messages.
    const hugePath = join(workDir, 'huge.bin')
    writeFileSync(hugePath, '')
    truncateSync(hugePath, 51 * 1024 * 1024)
    await expect(stack.send('rep_huge', [{ path: hugePath, name: 'huge.bin' }])).rejects.toThrow(
      new ConnectorActError(
        'connector_invalid_request',
        "Can't send huge.bin: too large (51.0 MB); iMessage accepts files up to 50 MB. Nothing was posted."
      )
    )
    stack.bridge.stop()
    stack.seamCtrl.dispose()
  })

  it('sanitizes filenames and sweeps stale outbound leftovers while keeping recent dirs', async () => {
    expect(safeOutboundFileName('../..//.env\0name.txt')).toBe('env_name.txt')
    expect(safeOutboundFileName('...')).toBe('file')

    const oldDir = join(outboundDir, 'old-run')
    const freshDir = join(outboundDir, 'fresh-run')
    mkdirSync(oldDir, { recursive: true })
    mkdirSync(freshDir, { recursive: true })
    writeFileSync(join(oldDir, 'a.pdf'), 'old')
    writeFileSync(join(freshDir, 'b.pdf'), 'fresh')
    const now = Date.now()
    const oldTime = new Date(now - 20 * 60_000)
    utimesSync(oldDir, oldTime, oldTime)

    await sweepStaleOutboundFiles(outboundDir, 10 * 60_000, now)
    expect(existsSync(oldDir)).toBe(false)
    expect(existsSync(freshDir)).toBe(true)
  })
})
