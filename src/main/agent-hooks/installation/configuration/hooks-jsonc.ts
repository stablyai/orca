import { applyEdits, modify, parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { readObservedFileSync as readFileSync } from '../../../filesystem/file-content-observation'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { splitByteOrderMark } from '../../../../shared/text/byte-order-mark'
import type { HooksConfig } from './hook-config-schema'
import { isPlainObject } from './hooks-json-read'
import {
  readCrashNulFilledHookConfigBackup,
  toHookConfigSource
} from './crash-nul-filled-hook-config-backup'

/** `text` is null when the file does not exist; edits then write fresh JSON. */
export type HooksJsoncSource = { text: string | null; config: HooksConfig }

export function parseHooksJsoncText(raw: string): HooksConfig | null {
  const errors: ParseError[] = []
  const parsed: unknown = parseJsonc(splitByteOrderMark(raw).text, errors)
  return errors.length === 0 && isPlainObject(parsed) ? parsed : null
}

/** For settings files their CLI reads as JSONC; null when unreadable or invalid, so nothing is overwritten. */
export function readHooksJsoncSource(configPath: string): HooksJsoncSource | null {
  let raw: string
  try {
    raw = readFileSync(configPath, 'utf-8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { text: null, config: {} } : null
  }
  return (
    readCrashNulFilledHookConfigBackup(configPath, raw, parseHooksJsoncText) ??
    toHookConfigSource(raw, parseHooksJsoncText(raw))
  )
}

/** Edits only the settings and hook events that changed, so the user's comments and layout survive. */
export function editHooksJsoncText(source: HooksJsoncSource, next: HooksConfig): string {
  if (source.text === null) {
    return `${JSON.stringify(next, null, 2)}\n`
  }
  const { bom, text: original } = splitByteOrderMark(source.text)
  const previous: Record<string, unknown> = source.config
  const after: Record<string, unknown> = next
  const paths: string[][] = []
  for (const key of new Set([...Object.keys(previous), ...Object.keys(after)])) {
    const [before, now] = [previous[key], after[key]]
    if (key === 'hooks' && isPlainObject(before) && isPlainObject(now)) {
      for (const event of new Set([...Object.keys(before), ...Object.keys(now)])) {
        if (JSON.stringify(before[event]) !== JSON.stringify(now[event])) {
          paths.push(['hooks', event])
        }
      }
    } else if (JSON.stringify(before) !== JSON.stringify(now)) {
      paths.push([key])
    }
  }
  let text = original
  for (const path of paths) {
    const value = path.reduce<unknown>(
      (at, key) => (isPlainObject(at) ? at[key] : undefined),
      after
    )
    // jsonc-parser removes the property when the value is undefined.
    const edits = modify(text, path, value, {
      formattingOptions: { insertSpaces: true, tabSize: 2 }
    })
    text = applyEdits(text, edits)
  }
  return bom + text
}
