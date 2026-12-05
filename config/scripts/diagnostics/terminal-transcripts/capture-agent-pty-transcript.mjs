// Capture real interactive CLI PTY bytes unchanged: pipes omit alternate screen/caret/dialog behavior.
// Preserve escapes/CRs/wrapping for detectors; usage in docs/reference/agent-pty-transcript-capture.md.
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  formatFindings,
  redactTranscript,
  scanTranscriptForSecrets
} from './pty-transcript-secret-scan.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../../..', '..')
const FIXTURE_DIR = join(REPO_ROOT, 'src', 'main', 'runtime', '__fixtures__')
const STOP_KEY = 0x1d // Ctrl-], consumed by the recorder and never forwarded to the agent.
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/

const USAGE = `Capture a raw agent PTY transcript into src/main/runtime/__fixtures__/.\n\n  node config/scripts/diagnostics/terminal-transcripts/capture-agent-pty-transcript.mjs --name <fixture-name> [options] -- <command> [args...]\n  node config/scripts/diagnostics/terminal-transcripts/capture-agent-pty-transcript.mjs --scan <file...> [--redact]\n\nOptions\n  --name <fixture-name>  Output fixture name, e.g. antigravity-ready-personal-non-gemini\n  --out <path>           Write somewhere other than the fixture directory\n  --cols <n> --rows <n>  Pin the PTY size (default: this terminal's size, else 120x40)\n  --duration <seconds>   Stop unattended after N seconds\n  --send "<ms>:<text>"   Type <text> into the PTY at <ms> (repeatable; \\r \\n \\t \\e escapes)\n  --resize-at <ms>:<cols>x<rows>\n                         Resize the PTY at <ms> (repeatable). The transcript gets an inline\n                         CSI 8;<rows>;<cols>t marker where it happened, and the sidecar lists it\n  --note "<text>"        Recorded in the <name>.meta.json sidecar\n  --scan <file...>       Scan existing transcripts for identifiers/credentials and exit\n  --redact               With --scan: rewrite each finding as a same-length placeholder\n\nPress Ctrl-] to end a capture. That key is consumed here, so the agent keeps whatever\ndialog it is showing — which is the only way to capture a dialog that owns the screen.`

function parseArgs(argv) {
  const options = {
    cols: null,
    rows: null,
    duration: null,
    scan: [],
    sends: [],
    resizes: [],
    redact: false
  }
  const command = []
  let cursor = 0
  let afterSeparator = false
  while (cursor < argv.length) {
    const arg = argv[cursor]
    if (afterSeparator) {
      command.push(arg)
      cursor += 1
      continue
    }
    if (arg === '--') {
      afterSeparator = true
    } else if (arg === '--redact') {
      options.redact = true
    } else if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--scan') {
      while (cursor + 1 < argv.length && !argv[cursor + 1].startsWith('--')) {
        cursor += 1
        options.scan.push(argv[cursor])
      }
    } else if (arg === '--send') {
      cursor += 1
      options.sends.push(parseSend(argv[cursor]))
    } else if (arg === '--resize-at') {
      cursor += 1
      options.resizes.push(parseResizeAt(argv[cursor]))
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2)
      cursor += 1
      options[key] = argv[cursor]
    }
    cursor += 1
  }
  for (const key of ['cols', 'rows', 'duration']) {
    options[key] = options[key] == null ? null : Number(options[key])
  }
  return { options, command }
}

// Construct control byte at runtime or formatter embeds unreadable raw escapes in source diffs.
const ESC = String.fromCharCode(27)
const SEND_ESCAPES = { r: '\r', n: '\n', t: '\t', e: ESC, '\\': '\\' }

/** `"<ms>:<text>"` — a keystroke to deliver at a fixed offset, for an unattended dialog capture. */
function parseSend(value) {
  const separator = String(value ?? '').indexOf(':')
  if (separator === -1) {
    throw new Error(`--send expects "<ms>:<text>", got ${String(value)}`)
  }
  const atMs = Number(value.slice(0, separator))
  if (!Number.isFinite(atMs)) {
    throw new Error(
      `--send delay must be a number of milliseconds, got ${value.slice(0, separator)}`
    )
  }
  const text = value
    .slice(separator + 1)
    .replace(/\\(.)/g, (whole, code) => SEND_ESCAPES[code] ?? whole)
  return { atMs, text }
}

/** `"<ms>:<cols>x<rows>"` — a PTY resize at a fixed offset, to capture the agent's repaint. */
function parseResizeAt(value) {
  const match = /^(\d+):(\d+)x(\d+)$/.exec(String(value ?? ''))
  if (!match || Number(match[2]) < 1 || Number(match[3]) < 1) {
    throw new Error(`--resize-at expects "<ms>:<cols>x<rows>", got ${String(value)}`)
  }
  return { atMs: Number(match[1]), cols: Number(match[2]), rows: Number(match[3]) }
}

// Why XTWINOPS "resize to rows;cols": a replay can apply it, and xterm ignores it by default.
function resizeMarker(cols, rows) {
  return `${ESC}[8;${rows};${cols}t`
}

function runScan(files, redact) {
  let failed = false
  for (const file of files) {
    const path = resolve(file)
    const text = readFileSync(path, 'utf8')
    if (redact) {
      const { text: redacted, redacted: count, residual } = redactTranscript(text)
      // Fail closed: a partly redacted transcript written back as success reads as safe to commit.
      if (residual.length > 0 || redacted.length !== text.length) {
        console.log(formatFindings(`${file} (left unchanged, redaction incomplete)`, residual))
        failed = true
        continue
      }
      writeFileSync(path, redacted)
      console.log(`${file}: redacted ${count} span(s) in place, same length each.`)
      continue
    }
    const findings = scanTranscriptForSecrets(text)
    console.log(formatFindings(file, findings))
    failed ||= findings.length > 0
  }
  return failed ? 1 : 0
}

function resolveSpawn(command) {
  // node-pty cannot run a .cmd/.bat shim directly on Windows; those need cmd.exe.
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command[0])) {
    return { file: 'cmd.exe', args: ['/c', `"${command[0]}"`, ...command.slice(1)] }
  }
  return { file: command[0], args: command.slice(1) }
}

async function runCapture(options, command) {
  const name = options.name
  if (typeof name === 'string' && !NAME_RE.test(name)) {
    console.error(`--name must be lowercase kebab-case; got ${name}`)
    return 2
  }
  const outPath = options.out ? resolve(options.out) : join(FIXTURE_DIR, `${name}.txt`)
  mkdirSync(dirname(outPath), { recursive: true })

  const pty = await import('node-pty').catch((error) => {
    console.error(
      `node-pty failed to load. Build it for plain node first:
  node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=node
${String(error)}`
    )
    return null
  })
  if (pty === null) {
    return 2
  }

  const cols = options.cols ?? process.stdout.columns ?? 120
  const rows = options.rows ?? process.stdout.rows ?? 40
  const { file, args } = resolveSpawn(command)
  const term = pty.spawn(file, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: process.cwd(),
    env: { ...process.env, TERM: 'xterm-256color' },
    encoding: null
  })

  const sink = createWriteStream(outPath)
  let recording = true
  let recordedBytes = 0
  const record = (bytes) => {
    sink.write(bytes)
    recordedBytes += bytes.length
  }
  term.onData((chunk) => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    // Stop recording before kill or shutdown repaint overwrites the dialog/mid-turn frame being captured.
    if (recording) {
      record(bytes)
    }
    process.stdout.write(bytes)
  })

  const wasRaw = process.stdin.isTTY === true && process.stdin.isRaw === true
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
  }
  process.stdin.resume()
  let stopping = false
  const stop = () => {
    if (stopping) {
      return
    }
    stopping = true
    recording = false
    try {
      term.kill()
    } catch {
      // The agent may have exited on its own; the transcript is already on disk.
    }
  }
  process.stdin.on('data', (chunk) => {
    if (chunk.includes(STOP_KEY)) {
      stop()
      return
    }
    term.write(chunk.toString('binary'))
  })
  // Scripted keystrokes use the real PTY when CI/agents have no interactive TTY.
  const sendTimers = options.sends.map((send) => setTimeout(() => term.write(send.text), send.atMs))
  const resizes = []
  const resizeTimers = options.resizes.map((resize) =>
    setTimeout(() => {
      if (!recording) {
        return
      }
      // Marker first: the repaint the resize triggers arrives after it in the byte stream.
      resizes.push({ ...resize, byteOffset: recordedBytes })
      record(Buffer.from(resizeMarker(resize.cols, resize.rows), 'utf8'))
      term.resize(resize.cols, resize.rows)
    }, resize.atMs)
  )
  const durationTimer = options.duration === null ? null : setTimeout(stop, options.duration * 1000)

  const exitCode = await new Promise((resolveExit) => {
    term.onExit(({ exitCode: code }) => resolveExit(code ?? 0))
  })
  for (const timer of [...sendTimers, ...resizeTimers]) {
    clearTimeout(timer)
  }
  if (durationTimer !== null) {
    clearTimeout(durationTimer)
  }
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(wasRaw)
  }
  process.stdin.pause()
  await new Promise((done) => sink.end(done))

  writeMeta(outPath, { command, cols, rows, resizes, note: options.note ?? null, exitCode })
  const findings = scanTranscriptForSecrets(readFileSync(outPath, 'utf8'))
  console.log(`\nTranscript: ${outPath}`)
  console.log(formatFindings('scrub check', findings))
  if (findings.length > 0) {
    console.log(
      `Scrub with:
  node config/scripts/diagnostics/terminal-transcripts/capture-agent-pty-transcript.mjs --scan ${outPath} --redact`
    )
  }
  return 0
}

function writeMeta(outPath, details) {
  const metaPath = outPath.replace(/\.txt$/, '.meta.json')
  writeFileSync(
    metaPath,
    `${JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        platform: process.platform,
        command: details.command,
        cols: details.cols,
        rows: details.rows,
        ...(details.resizes.length > 0 ? { resizes: details.resizes } : {}),
        note: details.note,
        exitCode: details.exitCode
      },
      null,
      2
    )}\n`
  )
}

async function main() {
  const { options, command } = parseArgs(process.argv.slice(2))
  if (options.help === true) {
    console.log(USAGE)
    return 0
  }
  if (options.scan.length > 0) {
    return runScan(options.scan, options.redact)
  }
  if (command.length === 0 || (options.name === undefined && options.out === undefined)) {
    console.error(USAGE)
    return 2
  }
  return runCapture(options, command)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      console.error(error)
      process.exitCode = 1
    }
  )
}

export { parseArgs, resizeMarker, resolveSpawn, runScan }
