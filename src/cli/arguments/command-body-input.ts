import { readFile } from 'node:fs/promises'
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
  const body = await readTextOrFileFlag(flags, cwd, 'body', options.required)
  if (body !== undefined && body.length > options.maximumCharacters) {
    throw new RuntimeClientError(
      options.tooLargeCode,
      `${options.label} must be at most ${options.maximumCharacters} characters`
    )
  }
  return body
}

/**
 * Reads `--<flag> <text>` or `--<flag>-file <path|->`, refusing both. A blank file or pipe is
 * refused unless `allowEmpty`: an empty pipe usually means the command feeding it failed.
 */
export async function readTextOrFileFlag(
  flags: Map<string, string | boolean>,
  cwd: string,
  flag: string,
  required: boolean,
  {
    allowEmpty = false,
    readFileInput
  }: { allowEmpty?: boolean; readFileInput?: (path: string, cwd: string) => Promise<string> } = {}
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
  return hasText
    ? getRequiredStringFlagAllowingEmpty(flags, flag)
    : readFileInput
      ? readFileInput(getRequiredStringFlag(flags, fileFlag), cwd)
      : readBodyFile(getRequiredStringFlag(flags, fileFlag), cwd, flag, allowEmpty)
}

async function readBodyFile(
  path: string,
  cwd: string,
  flag: string,
  allowEmpty: boolean
): Promise<string> {
  if (path === '-') {
    const text = await readStdin('body')
    return allowEmpty || text.trim() ? text : refuseBlank(`Missing ${flag} from stdin`)
  }
  const isWslLinuxPath = Boolean(
    getWslCallerDistro(cwd) && path.startsWith('/') && !path.startsWith('//')
  )
  // Native absolute paths stay verbatim as before; WSL Linux paths are normalized while translating.
  const resolved = !isWslLinuxPath && isAbsolute(path) ? path : resolveCallerFilePath(path, cwd)
  const bytes = await readFile(resolved).catch((error: unknown) => {
    const reason = error instanceof Error && 'code' in error ? String(error.code) : String(error)
    throw new RuntimeClientError('invalid_argument', `Could not read ${resolved}: ${reason}`)
  })
  const text = decodeInputText(bytes, resolved)
  return allowEmpty || text.trim() ? text : refuseBlank(`Missing ${flag}: ${resolved} is empty`)
}

function refuseBlank(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}
