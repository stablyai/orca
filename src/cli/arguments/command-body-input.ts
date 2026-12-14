import { readFile, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { resolveCallerFilePath } from './caller-file-path'
import { decodeInputText, readStdin } from './flag-or-stdin-payload'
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
  const body = await readTextOrFileFlag(flags, cwd, 'body', options.required, (path, directory) =>
    readBodyFile(path, directory, options)
  )
  if (body !== undefined && body.length > options.maximumCharacters) {
    throw bodyTooLarge(options)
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

function bodyTooLarge(options: BodyOptions): RuntimeClientError {
  return new RuntimeClientError(
    options.tooLargeCode,
    `${options.label} must be at most ${options.maximumCharacters} characters`
  )
}

async function readBodyFile(path: string, cwd: string, options?: BodyOptions): Promise<string> {
  const maximumBytes = options ? options.maximumCharacters * 4 : undefined
  if (path !== '-') {
    const isWslLinuxPath = Boolean(
      getWslCallerDistro(cwd) && path.startsWith('/') && !path.startsWith('//')
    )
    // Native absolute paths stay verbatim as before; WSL Linux paths are normalized while translating.
    const resolved = !isWslLinuxPath && isAbsolute(path) ? path : resolveCallerFilePath(path, cwd)
    const bytes = await (async () => {
      if (options && maximumBytes !== undefined && (await stat(resolved)).size > maximumBytes) {
        throw bodyTooLarge(options)
      }
      return readFile(resolved)
    })().catch((error: unknown) => {
      if (error instanceof RuntimeClientError) {
        throw error
      }
      const reason = error instanceof Error && 'code' in error ? String(error.code) : String(error)
      throw new RuntimeClientError('invalid_argument', `Could not read ${resolved}: ${reason}`)
    })
    return decodeInputText(bytes, resolved)
  }
  return readStdin(
    'body',
    options && maximumBytes !== undefined
      ? { maximumBytes, onExceeded: () => bodyTooLarge(options) }
      : undefined
  )
}
