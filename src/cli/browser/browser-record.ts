import { statSync } from 'node:fs'
import { dirname, extname } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalPositiveIntegerFlag, getRequiredStringFlag } from '../arguments/flags'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { printResult } from '../output/command-result-output'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'
import { RuntimeClientError } from '../runtime/connection/types'
import { getBrowserCommandTarget } from './browser-command-target'

const MAX_FPS = 60

type RecordStartResult = { path: string; fps: number }
type RecordStopResult = { path: string; fps: number; frames: number }

export const BROWSER_RECORD_HANDLERS: Record<string, CommandHandler> = {
  'record start': async ({ flags, client, cwd, json }) => {
    const command = buildRecordStartCommand(flags, cwd, client.isRemote)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<RecordStartResult>('browser.exec', { command, ...target })
    const stop = buildRecordStopHint(target, client.environmentSelector)
    printResult(
      result,
      json,
      (v) =>
        `Recording at ${v.fps} fps to ${v.path}${client.isRemote ? ' on the Orca host' : ''}. Run ${stop} to save it.`
    )
  },
  'record stop': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const response = await client.call<RecordStopResult>('browser.exec', {
      command: 'record stop',
      ...target
    })
    const { path, fps, frames } = response.result
    const result = {
      ...response.result,
      durationSeconds: Number((frames / fps).toFixed(2)),
      // The file is on the host, so only a local caller can measure it.
      sizeBytes: client.isRemote ? undefined : statSync(path, { throwIfNoEntry: false })?.size
    }
    printResult({ ...response, result }, json, (v) => {
      const size = v.sizeBytes === undefined ? '' : `, ${Math.ceil(v.sizeBytes / 1024)} KB`
      return `Saved ${v.path}${client.isRemote ? ' on the Orca host' : ''} (${v.durationSeconds}s${size})`
    })
  }
}

export function buildRecordStartCommand(
  flags: Map<string, string | boolean>,
  cwd: string,
  isRemote: boolean
): string {
  const path = resolveRepoPathArgument(
    getRequiredStringFlag(flags, 'path'),
    cwd,
    isRemote,
    'Remote recording'
  )
  if (!['.webm', '.mp4'].includes(extname(path))) {
    throw new RuntimeClientError('invalid_argument', '--path must end in .webm or .mp4')
  }
  // agent-browser starts anyway and only fails at stop, after the take is lost.
  if (!isRemote && !statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory()) {
    throw new RuntimeClientError('invalid_argument', `Folder does not exist: ${dirname(path)}`)
  }
  const fps = getOptionalPositiveIntegerFlag(flags, 'fps')
  if (fps !== undefined && fps > MAX_FPS) {
    throw new RuntimeClientError('invalid_argument', `--fps must be between 1 and ${MAX_FPS}`)
  }
  return [
    'record start',
    quoteForParseShellArgs(path),
    ...(fps === undefined ? [] : [`--fps ${fps}`]),
    ...(flags.has('cursor') ? ['--cursor'] : [])
  ].join(' ')
}

// The take lives in the page's session, so stop must reach the same page even if the routed tab moves.
// Without a page, repeat the worktree: remote stop refuses to run without one of the two.
export function buildRecordStopHint(
  target: { page?: string; worktree?: string },
  environment: string | null | undefined
): string {
  const scope =
    target.page !== undefined
      ? `--page ${quoteCliCommandArgument(target.page)}`
      : target.worktree !== undefined
        ? `--worktree ${quoteCliCommandArgument(target.worktree)}`
        : undefined
  return [
    'orca record stop',
    ...(scope === undefined ? [] : [scope]),
    ...(!environment ? [] : [`--environment ${quoteCliCommandArgument(environment)}`])
  ].join(' ')
}

// parseShellArgs has no escapes, so an apostrophe has to sit in its own double quotes.
function quoteForParseShellArgs(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`
}
