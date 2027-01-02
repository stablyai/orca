import { RuntimeClientError } from '../runtime/connection/types'
import { REPEATED_FLAG_SEPARATOR } from './args'
import { describeQuoteStrippedJsonFlag } from './quote-stripped-json-flag'
import type { RepoKind } from '#shared/repository/repo-types'
import {
  BROWSER_MOUSE_BUTTONS,
  isBrowserMouseButton,
  type BrowserMouseButton
} from '#shared/browser/browser-mouse-buttons'

export function getOptionalRepoKind(flags: Map<string, string | boolean>): RepoKind | undefined {
  // Why: callers default to git when kind is absent, so an empty --kind must fail instead of falling back.
  const kind = getOptionalStringFlagAllowingEmpty(flags, 'kind')
  if (kind === undefined || kind === 'git' || kind === 'folder') {
    return kind
  }
  throw new RuntimeClientError('invalid_argument', '--kind must be git or folder')
}

export function getOptionalImageFormatFlag(
  flags: Map<string, string | boolean>,
  name: string
): 'png' | 'jpeg' | undefined {
  // Why: browser screenshots used to take any value, so keep `jpg` and uppercase spellings working.
  const format = getOptionalStringFlag(flags, name)?.toLowerCase()
  if (format === undefined || format === 'png' || format === 'jpeg') {
    return format
  }
  if (format === 'jpg') {
    return 'jpeg'
  }
  throw new RuntimeClientError('invalid_argument', `--${name} must be png or jpeg`)
}

export function getOptionalMouseButtonFlag(
  flags: Map<string, string | boolean>,
  name: string
): BrowserMouseButton | undefined {
  // Why: the browser presses left for any button it does not know, so a typo or an empty value must fail here.
  const button = getOptionalStringFlagAllowingEmpty(flags, name)?.toLowerCase()
  if (button === undefined || isBrowserMouseButton(button)) {
    return button
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `--${name} must be one of: ${BROWSER_MOUSE_BUTTONS.join(', ')}`
  )
}

export function getRequiredStringFlag(flags: Map<string, string | boolean>, name: string): string {
  const value = flags.get(name)
  rejectValuelessFlag(value, name)
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  throw new RuntimeClientError('invalid_argument', `Missing required --${name}`)
}

export function getRequiredNonBlankStringFlag(
  flags: Map<string, string | boolean>,
  name: string
): string {
  const value = getRequiredStringFlag(flags, name)
  if (value.trim().length > 0) {
    return value
  }
  throw new RuntimeClientError('invalid_argument', `Missing required --${name}`)
}

export function getRequiredStringFlagAllowingEmpty(
  flags: Map<string, string | boolean>,
  name: string
): string {
  const value = flags.get(name)
  rejectValuelessFlag(value, name)
  if (typeof value === 'string') {
    return value
  }
  throw new RuntimeClientError('invalid_argument', `Missing required --${name}`)
}

/** Reads an empty value as absent. Where that would ignore what the user typed, use `getPresentStringFlag`, which refuses it. */
export function getOptionalStringFlag(
  flags: Map<string, string | boolean>,
  name: string
): string | undefined {
  const value = flags.get(name)
  rejectValuelessFlag(value, name)
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

// Clearing flags (e.g. `worktree set --comment ""`) must keep the empty value instead of dropping it.
export function getOptionalStringFlagAllowingEmpty(
  flags: Map<string, string | boolean>,
  name: string
): string | undefined {
  const value = flags.get(name)
  rejectValuelessFlag(value, name)
  return typeof value === 'string' ? value : undefined
}

function requirePromptText(prompt: string): string {
  if (!prompt.trim()) {
    throw new RuntimeClientError('invalid_argument', '--prompt requires non-whitespace text')
  }
  return prompt
}

export function getPromptFlag(flags: Map<string, string | boolean>): string {
  return requirePromptText(getRequiredStringFlag(flags, 'prompt'))
}

// An empty --prompt must fail like a blank one instead of being dropped as absent.
export function getOptionalPromptFlag(flags: Map<string, string | boolean>): string | undefined {
  const prompt = getOptionalStringFlagAllowingEmpty(flags, 'prompt')
  return prompt === undefined ? undefined : requirePromptText(prompt)
}

export function getPresentStringFlag(
  flags: Map<string, string | boolean>,
  name: string
): string | undefined {
  if (!flags.has(name)) {
    return undefined
  }
  const value = flags.get(name)
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  throw new RuntimeClientError('invalid_argument', `Missing value for --${name}`)
}

// A present but blank selector (e.g. `--site "$UNSET"`) must fail, not fall back to the default.
export function getPresentNonBlankStringFlag(
  flags: Map<string, string | boolean>,
  name: string
): string | undefined {
  const value = getPresentStringFlag(flags, name)?.trim()
  if (value === '') {
    throw new RuntimeClientError('invalid_argument', `Missing value for --${name}`)
  }
  return value
}

// A missing valued flag must fail: silently regenerating mutation IDs can submit prompts twice.
export function rejectValuelessFlag(value: string | boolean | undefined, name: string): void {
  if (value === true) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${name} requires a value; it was passed with none.`
    )
  }
}

/** Detect shell-stripped JSON quotes before downstream parsing so the error names the argv boundary. */
export function getOptionalJsonFlag(
  flags: Map<string, string | boolean>,
  name: string
): string | undefined {
  const value = getPresentStringFlag(flags, name)
  if (value === undefined) {
    return undefined
  }
  const mangled = describeQuoteStrippedJsonFlag(name, value)
  if (mangled) {
    throw new RuntimeClientError('invalid_argument', mangled)
  }
  return value
}

export function getRepeatedStringFlag(
  flags: Map<string, string | boolean>,
  name: string
): string[] {
  const value = getOptionalStringFlag(flags, name)
  return value === undefined
    ? []
    : value.split(REPEATED_FLAG_SEPARATOR).filter((entry) => entry.length > 0)
}

// A blank repeatable flag (`--file "$REPORT"`, unset var) must fail, not silently drop the file.
export function getPresentNonBlankRepeatedStringFlag(
  flags: Map<string, string | boolean>,
  name: string
): string[] {
  const raw = getOptionalStringFlagAllowingEmpty(flags, name)
  if (raw === undefined) {
    return []
  }
  const values = raw.split(REPEATED_FLAG_SEPARATOR)
  if (values.some((value) => value.trim() === '')) {
    throw new RuntimeClientError('invalid_argument', `Missing value for --${name}`)
  }
  return values
}

export function getOptionalNumberFlag(
  flags: Map<string, string | boolean>,
  name: string
): number | undefined {
  const value = flags.get(name)
  rejectValuelessFlag(value, name)
  if (typeof value !== 'string' || value.length === 0) {
    return undefined
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new RuntimeClientError('invalid_argument', `Invalid numeric value for --${name}`)
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) {
    throw new RuntimeClientError('invalid_argument', `Invalid numeric value for --${name}`)
  }
  return parsed
}

export function getOptionalPositiveIntegerFlag(
  flags: Map<string, string | boolean>,
  name: string
): number | undefined {
  const value = getOptionalNumberFlag(flags, name)
  if (value === undefined) {
    return undefined
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new RuntimeClientError('invalid_argument', `Invalid positive integer for --${name}`)
  }
  return value
}

export function getOptionalNonNegativeIntegerFlag(
  flags: Map<string, string | boolean>,
  name: string
): number | undefined {
  const value = getOptionalNumberFlag(flags, name)
  if (value === undefined) {
    return undefined
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new RuntimeClientError('invalid_argument', `Invalid non-negative integer for --${name}`)
  }
  return value
}

// A present but blank numeric selector (e.g. `--element-index "$IDX"`) must fail, not fall back to another target.
export function getPresentNonNegativeIntegerFlag(
  flags: Map<string, string | boolean>,
  name: string
): number | undefined {
  if (!flags.has(name)) {
    return undefined
  }
  const value = getOptionalNonNegativeIntegerFlag(flags, name)
  if (value === undefined) {
    throw new RuntimeClientError('invalid_argument', `Missing value for --${name}`)
  }
  return value
}

export function getRequiredPositiveNumber(
  flags: Map<string, string | boolean>,
  name: string
): number {
  const raw = getRequiredStringFlag(flags, name)
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new RuntimeClientError('invalid_argument', `--${name} must be a positive number`)
  }
  return value
}

export function getRequiredFiniteNumber(
  flags: Map<string, string | boolean>,
  name: string
): number {
  const raw = getRequiredStringFlag(flags, name).trim()
  const value = raw.length === 0 ? Number.NaN : Number(raw)
  if (!Number.isFinite(value)) {
    throw new RuntimeClientError('invalid_argument', `--${name} must be a valid number`)
  }
  return value
}

export function getOptionalNullableNumberFlag(
  flags: Map<string, string | boolean>,
  name: string
): number | null | undefined {
  const value = flags.get(name)
  rejectValuelessFlag(value, name)
  if (value === 'null' || value === 'none') {
    return null
  }
  return getOptionalNumberFlag(flags, name)
}
