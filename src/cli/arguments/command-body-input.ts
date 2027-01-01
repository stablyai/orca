import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { resolveCallerFilePath } from './caller-file-path'
import { decodeInputText, readStdin, unreadableInputError } from './flag-or-stdin-payload'
import { getRequiredStringFlag, getRequiredStringFlagAllowingEmpty } from './flags'
import { RuntimeClientError } from '../runtime/connection/types'

type BodyOptions = {
  required: boolean
  maximumCharacters: number
  tooLargeCode: string
  label: string
}

export function readCommandBody(
  flags: Map<string, string | boolean>,
  cwd: string,
  options: BodyOptions & { required: true }
): Promise<string>
export function readCommandBody(
  flags: Map<string, string | boolean>,
  cwd: string,
  options: BodyOptions
): Promise<string | undefined>
export async function readCommandBody(
  flags: Map<string, string | boolean>,
  cwd: string,
  options: BodyOptions
): Promise<string | undefined> {
  const body = await readTextOrFileFlag(flags, cwd, 'body', options.required)
  if (body !== undefined && body.length > options.maximumCharacters) {
    throw new RuntimeClientError(
      options.tooLargeCode,
      `${options.label} must be at most ${options.maximumCharacters} characters`
    )
  }
  return body
}

/** Reads `--<flag> <text>` or `--<flag>-file <path|->`, refusing both and a blank file or stdin. */
export async function readTextOrFileFlag(
  flags: Map<string, string | boolean>,
  cwd: string,
  flag: string,
  required: boolean,
  readFileInput = readBodyFile
): Promise<string | undefined> {
  const fileFlag = `${flag}-file`
  const hasText = flags.has(flag)
  const hasFile = flags.has(fileFlag)
  if (hasText && hasFile) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Use either --${flag} or --${fileFlag}, not both`
    )
  }
  if (!hasText && !hasFile) {
    if (required) {
      throw new RuntimeClientError('invalid_argument', `Missing --${flag} or --${fileFlag}`)
    }
    return undefined
  }
  if (hasText) {
    return getRequiredStringFlagAllowingEmpty(flags, flag)
  }
  const path = getRequiredStringFlag(flags, fileFlag)
  const text = await readFileInput(path, cwd)
  // A failed pipe or a wrong file must not send an empty message; inline `--<flag> ""` stays deliberate.
  if (!text.trim()) {
    const source = path === '-' ? 'stdin' : path
    throw new RuntimeClientError('invalid_argument', `Missing --${flag}: ${source} is empty`)
  }
  return text
}

/** Refuses an inline `--<flag>` made only of spaces; readTextOrFileFlag already refuses a blank file. */
export function refuseWhitespaceOnlyText(flags: Map<string, string | boolean>, flag: string): void {
  const text = flags.get(flag)
  if (typeof text === 'string' && text !== '' && !text.trim()) {
    throw new RuntimeClientError('invalid_argument', `Missing --${flag} or --${flag}-file`)
  }
}

/** The text of a file the caller named, or of stdin for `-`. */
export async function readBodyFile(path: string, cwd: string): Promise<string> {
  if (path !== '-') {
    const isWslLinuxPath = Boolean(
      getWslCallerDistro(cwd) && path.startsWith('/') && !path.startsWith('//')
    )
    // Native absolute paths stay verbatim as before; WSL Linux paths are normalized while translating.
    const resolved = !isWslLinuxPath && isAbsolute(path) ? path : resolveCallerFilePath(path, cwd)
    const bytes = await readFile(resolved).catch((error: unknown) => {
      throw unreadableInputError(resolved, error)
    })
    return decodeInputText(bytes, resolved)
  }
  return readStdin('body')
}
