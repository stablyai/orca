// `orca drive|docs|sheets`: Drive, Docs and Sheets as the Google account the host has connected;
// this reads the command's files and text here and prints the host's answer.
import { basename } from 'node:path'
import { DRIVE_UPLOAD_MAX_BYTES } from '../../shared/rpc-contract/google-files-params'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { printResult } from '../output/command-result-output'
import {
  formatDocsRead,
  formatDocsWrite,
  formatDriveList,
  formatDriveRead,
  formatDriveWrite,
  formatSheetsRead,
  formatSheetsWrite
} from './google-files-format'
import { cliFlagArgument, cliPositionalArgument } from './google-read-format'
import { RuntimeClientError } from '../runtime/connection/types'
import { callGoogle, downloadFromGoogle, googleCallParams } from './google-call'
import {
  attachedFile,
  refuseForwardedShell,
  refuseOutWithoutDownload,
  saveDownload
} from '../slack/slack-action-files'
import { followUpServerFlag } from '../hosts/remote-server-selection'

type Flags = HandlerContext['flags']

/** The named flags that were given, by the RPC's names for them. */
function optional(flags: Flags, names: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(names).flatMap(([flag, param]) => {
      const value = getPresentStringFlag(flags, flag)
      if (value?.trim() === '') {
        invalid(`Missing value for --${flag}`)
      }
      return value !== undefined ? [[param, value]] : []
    })
  )
}

const on = (flags: Flags, name: string) => (flags.get(name) === true ? { [name]: true } : {})

function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

/** `--download` saves the whole file via a separate RPC, so `--offset` would be silently ignored. */
export function assertDriveReadFlags(flags: ReadonlyMap<string, string | boolean>): void {
  if (flags.has('download') && flags.has('offset')) {
    invalid('--offset only applies when reading text and cannot be combined with --download.')
  }
}

async function body(flags: Flags, cwd: string): Promise<string> {
  return (await readTextOrFileFlag(flags, cwd, 'body', true)) ?? ''
}

/** The plain digits of a whole number typed with a fraction or exponent and over 15 significant digits. */
function wholeNumberDigits(source: string): string | undefined {
  const parts = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(source)
  if (!parts) {
    return undefined
  }
  const [, sign, whole, fraction = '', exponent = '0'] = parts
  const digits = `${whole}${fraction}`.replace(/^0+/, '')
  const point = digits.length - fraction.length + Number(exponent)
  const isLong = /[1-9]/.test(digits.slice(15))
  const isWhole = !/[1-9]/.test(digits.slice(point))
  return isLong && isWhole ? sign + digits.slice(0, point).padEnd(point, '0') : undefined
}

/** JSON numbers round past 2^53, so a longer ID keeps its typed digits as text. */
function exactInteger(_key: string, value: unknown, context?: { source?: string }): unknown {
  const source = context?.source ?? ''
  if (typeof value !== 'number' || Math.abs(value) <= Number.MAX_SAFE_INTEGER) {
    return value
  }
  if (/^-?\d+$/.test(source)) {
    return source
  }
  // A finite value also bounds the expansion to 309 digits.
  return Number.isFinite(value) ? (wholeNumberDigits(source) ?? value) : value
}

async function values(flags: Flags, cwd: string): Promise<unknown[][]> {
  const text = (await readTextOrFileFlag(flags, cwd, 'values', true)) ?? ''
  const parsed: unknown = (() => {
    try {
      return JSON.parse(text, exactInteger)
    } catch {
      return invalid('--values must be JSON: an array of rows, e.g. [["Ada",42]].')
    }
  })()
  if (!Array.isArray(parsed) || !parsed.every((row) => Array.isArray(row))) {
    invalid(
      '--values must be an array of rows, e.g. [["Ada",42]]; one row is [["Ada",42]], not ["Ada",42].'
    )
  }
  return parsed
}

async function pairs(flags: Flags, cwd: string) {
  if (flags.has('pairs-file')) {
    if (flags.has('old') || flags.has('new')) {
      invalid('Give either "<old>" "<new>" or --pairs-file, not both.')
    }
    const text = (await readTextOrFileFlag(flags, cwd, 'pairs', true)) ?? ''
    try {
      const parsed: unknown = JSON.parse(text)
      if (Array.isArray(parsed)) {
        return parsed
      }
    } catch {
      // Falls through to the shape hint.
    }
    return invalid('--pairs-file must be a JSON list like [{"old":"teh","new":"the"}].')
  }
  const replacement = flags.get('new')
  if (typeof replacement !== 'string') {
    invalid(
      `Give the exact old text and the new text: ${resolveInvokedCliCommand()} docs replace <doc> "<old>" "<new>".`
    )
  }
  return [{ old: getRequiredStringFlag(flags, 'old'), new: replacement }]
}

const sheetValues = async (flags: Flags, cwd: string) => ({
  ...googleCallParams(flags),
  ref: getRequiredStringFlag(flags, 'ref'),
  ...optional(flags, { tab: 'tab' }),
  values: await values(flags, cwd),
  ...on(flags, 'formulas')
})

export const GOOGLE_FILES_HANDLERS: Record<string, CommandHandler> = {
  'drive search': async ({ flags, client, json }) => {
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    // Why: empty words list the newest files and an empty --page is page one; neither is an error.
    const query = getOptionalStringFlag(flags, 'query')
    const page = getOptionalStringFlag(flags, 'page')
    const result = await callGoogle(client, 'google.drive.search', {
      ...googleCallParams(flags),
      ...(query ? { query } : {}),
      ...optional(flags, { in: 'in' }),
      ...(page ? { pageToken: page } : {}),
      ...(limit !== undefined ? { limit } : {})
    })
    const inFolder = getOptionalStringFlag(flags, 'in')
    const again = [
      `${resolveInvokedCliCommand()} drive search`,
      ...(query ? [cliPositionalArgument('query', query)] : []),
      ...(inFolder ? [cliFlagArgument('in', inFolder)] : [])
    ]
    printResult(result, json, (view) =>
      formatDriveList(view, again.join(' '), limit, followUpServerFlag(flags))
    )
  },
  'drive list': async ({ flags, client, json }) => {
    const folder = getRequiredStringFlag(flags, 'folder')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const page = getOptionalStringFlag(flags, 'page')
    const result = await callGoogle(client, 'google.drive.list', {
      ...googleCallParams(flags),
      folder,
      ...(page ? { pageToken: page } : {}),
      ...(limit !== undefined ? { limit } : {})
    })
    const more = `${resolveInvokedCliCommand()} drive list ${cliPositionalArgument('folder', folder)}`
    printResult(result, json, (view) =>
      formatDriveList(view, more, limit, followUpServerFlag(flags))
    )
  },
  'drive read': async ({ flags, client, json, cwd }) => {
    refuseOutWithoutDownload(flags)
    assertDriveReadFlags(flags)
    // `--download <file>`, as gmail and slack read take it; a bare --download after the file works too.
    const download = flags.get('download')
    if (download !== undefined) {
      refuseForwardedShell()
      const out = getPresentStringFlag(flags, 'out')
      const { reply, data } = await downloadFromGoogle(client, 'google.drive.download', {
        ...googleCallParams(flags),
        ref: typeof download === 'string' ? download : getRequiredStringFlag(flags, 'ref')
      })
      const file = reply.result
      const savedTo = await saveDownload(cwd, out, { id: file.file.id, name: file.name, data })
      printResult(
        { ...reply, result: { ...file, savedTo } },
        json,
        () => `Saved ${file.name} to ${savedTo}`
      )
      return
    }
    const ref = getRequiredStringFlag(flags, 'ref')
    const offset = getOptionalNonNegativeIntegerFlag(flags, 'offset')
    const result = await callGoogle(client, 'google.drive.read', {
      ...googleCallParams(flags),
      ref,
      ...(offset !== undefined ? { offset } : {})
    })
    printResult(result, json, (view) => formatDriveRead(view, followUpServerFlag(flags)))
  },
  'drive upload': async ({ flags, client, json, cwd }) => {
    const file = await attachedFile(cwd, getRequiredStringFlag(flags, 'path'), {
      maxBytes: DRIVE_UPLOAD_MAX_BYTES,
      verb: 'upload'
    })
    const result = await callGoogle(client, 'google.drive.upload', {
      ...googleCallParams(flags),
      name: basename(file.name),
      data: file.data,
      ...optional(flags, { folder: 'folder' }),
      ...on(flags, 'convert')
    })
    printResult(result, json, formatDriveWrite)
  },
  'drive mkdir': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.drive.mkdir', {
      ...googleCallParams(flags),
      name: getRequiredStringFlag(flags, 'name'),
      ...optional(flags, { in: 'in' })
    })
    printResult(result, json, formatDriveWrite)
  },
  'drive move': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.drive.move', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      folder: getRequiredStringFlag(flags, 'folder')
    })
    printResult(result, json, formatDriveWrite)
  },
  'drive share': async ({ flags, client, json }) => {
    const people = getRequiredStringFlag(flags, 'with')
      .split(/[\s,]+/)
      .filter(Boolean)
    const result = await callGoogle<'google.drive.share', Record<string, unknown>>(
      client,
      'google.drive.share',
      {
        ...googleCallParams(flags),
        ref: getRequiredStringFlag(flags, 'ref'),
        with: people,
        // Why: `--role ""` must fail instead of silently sharing as reader.
        role: getPresentStringFlag(flags, 'role') ?? 'reader',
        ...(flags.get('no-notify') === true ? { notify: false } : {})
      }
    )
    printResult(result, json, formatDriveWrite)
  },
  'docs read': async ({ flags, client, json }) => {
    const offset = getOptionalNonNegativeIntegerFlag(flags, 'offset')
    const result = await callGoogle(client, 'google.docs.read', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      ...(offset !== undefined ? { offset } : {})
    })
    printResult(result, json, (view) => formatDocsRead(view, followUpServerFlag(flags)))
  },
  'docs create': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle(client, 'google.docs.create', {
      ...googleCallParams(flags),
      title: getRequiredStringFlag(flags, 'title'),
      markdown: await body(flags, cwd),
      ...optional(flags, { folder: 'folder' })
    })
    printResult(result, json, formatDocsWrite)
  },
  'docs append': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle(client, 'google.docs.append', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      markdown: await body(flags, cwd)
    })
    printResult(result, json, formatDocsWrite)
  },
  'docs replace': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle(client, 'google.docs.replace', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      pairs: await pairs(flags, cwd),
      ...on(flags, 'suggest'),
      ...on(flags, 'all'),
      ...(flags.get('match-case') === true ? { matchCase: true } : {})
    })
    printResult(result, json, formatDocsWrite)
  },
  'docs comment': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle(client, 'google.docs.comment', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      text: await body(flags, cwd),
      ...optional(flags, { on: 'on' })
    })
    printResult(result, json, formatDocsWrite)
  },
  'sheets create': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.sheets.create', {
      ...googleCallParams(flags),
      title: getRequiredStringFlag(flags, 'title')
    })
    printResult(result, json, formatSheetsWrite)
  },
  'sheets read': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.sheets.read', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      ...optional(flags, { tab: 'tab', range: 'range' })
    })
    printResult(result, json, (view) => formatSheetsRead(view, followUpServerFlag(flags)))
  },
  'sheets write': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle<'google.sheets.write', Record<string, unknown>>(
      client,
      'google.sheets.write',
      {
        ...(await sheetValues(flags, cwd)),
        range: getRequiredStringFlag(flags, 'range')
      }
    )
    printResult(result, json, formatSheetsWrite)
  },
  'sheets append': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle<'google.sheets.append', Record<string, unknown>>(
      client,
      'google.sheets.append',
      await sheetValues(flags, cwd)
    )
    printResult(result, json, formatSheetsWrite)
  },
  'sheets upsert': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle<'google.sheets.upsert', Record<string, unknown>>(
      client,
      'google.sheets.upsert',
      {
        ...(await sheetValues(flags, cwd)),
        key: getRequiredStringFlag(flags, 'key')
      }
    )
    printResult(result, json, formatSheetsWrite)
  }
}
