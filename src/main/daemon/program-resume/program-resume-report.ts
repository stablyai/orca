import { createHash, timingSafeEqual } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type { ProgramResumeCommand } from '../../../shared/program-resume/command'

export const PROGRAM_RESUME_OSC_PREFIX = '\x1b]7577;'
/** Above the protocol's 2048-byte floor, so long session paths still fit. */
export const PROGRAM_RESUME_MAX_BODY_LENGTH = 8192

const MAX_ARGV_ELEMENTS = 256
const MAX_CLOCK_SKEW_SECONDS = 60
const KEYS = ['pid', 'time', 'argv', 'cwd', 'clear', 'need', 'mac']
const SIGNED_BODY_RE = /^(.+):mac=([0-9a-f]{64})$/
const PAIR_RE = /^([a-z]+)=([A-Za-z0-9_.,+/=-]*)$/
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/

/** `reject` is authentic but unusable: it removes its owner's record. Null is ignored outright. */
export type ProgramResumeReport = { pid: number; time: number } & (
  | { kind: 'set'; command: ProgramResumeCommand }
  | { kind: 'clear' }
  | { kind: 'reject' }
)

function parsePositiveInteger(value: string | undefined): number | null {
  if (value === undefined || !/^[1-9][0-9]*$/.test(value)) {
    return null
  }
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function hasControlChar(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true
    }
  }
  return false
}

function decodeText(encoded: string): string | null {
  if (!BASE64_RE.test(encoded)) {
    return null
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      Buffer.from(encoded, 'base64')
    )
    return hasControlChar(text) ? null : text
  } catch {
    return null
  }
}

function isAbsolutePath(value: string, platform: NodeJS.Platform): boolean {
  // win32.isAbsolute also accepts `\dir`, which depends on the current drive.
  return platform === 'win32'
    ? win32.isAbsolute(value) && /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(value)
    : posix.isAbsolute(value)
}

function isUsableProgram(program: string, platform: NodeJS.Platform): boolean {
  if (isAbsolutePath(program, platform)) {
    return true
  }
  const hasSeparator = platform === 'win32' ? /[\\/:]/.test(program) : program.includes('/')
  return program !== '' && !program.startsWith('-') && !hasSeparator
}

function parseCommand(
  argvValue: string,
  cwdValue: string | undefined,
  platform: NodeJS.Platform
): ProgramResumeCommand | null {
  const encoded = argvValue.split(',')
  if (encoded.length > MAX_ARGV_ELEMENTS) {
    return null
  }
  const argv: string[] = []
  for (const element of encoded) {
    const text = decodeText(element)
    if (text === null) {
      return null
    }
    argv.push(text)
  }
  if (!isUsableProgram(argv[0], platform)) {
    return null
  }
  if (cwdValue === undefined) {
    return { argv }
  }
  const cwd = decodeText(cwdValue)
  return cwd !== null && isAbsolutePath(cwd, platform) ? { argv, cwd } : null
}

/** Verifies one OSC 7577 body before reading anything else in it. */
export function parseProgramResumeReport(
  body: string,
  token: string,
  nowMs: number,
  platform: NodeJS.Platform = process.platform
): ProgramResumeReport | null {
  const signed = SIGNED_BODY_RE.exec(body)
  if (!signed) {
    return null
  }
  const [, content, mac] = signed
  const expected = createHash('sha256').update(`${content}:${token}`, 'utf8').digest()
  if (!timingSafeEqual(expected, Buffer.from(mac, 'hex'))) {
    return null
  }
  const values = new Map<string, string>()
  let malformed = false
  for (const pair of content.split(':')) {
    const match = PAIR_RE.exec(pair)
    if (!match || match[1] === 'mac' || values.has(match[1])) {
      malformed = true
      continue
    }
    values.set(match[1], match[2])
  }
  const time = parsePositiveInteger(values.get('time'))
  if (time === null || Math.abs(nowMs / 1000 - time) > MAX_CLOCK_SKEW_SECONDS) {
    return null
  }
  const pid = parsePositiveInteger(values.get('pid'))
  if (pid === null) {
    return null
  }
  const argv = values.get('argv')
  const clear = values.get('clear')
  const needsUnknownKey = values
    .get('need')
    ?.split(',')
    .some((key) => !KEYS.includes(key))
  if (malformed || needsUnknownKey || (argv === undefined) === (clear === undefined)) {
    return { kind: 'reject', pid, time }
  }
  if (argv === undefined) {
    return { kind: clear === '1' ? 'clear' : 'reject', pid, time }
  }
  const command = parseCommand(argv, values.get('cwd'), platform)
  return command ? { kind: 'set', pid, time, command } : { kind: 'reject', pid, time }
}
