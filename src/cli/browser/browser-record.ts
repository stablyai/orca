import { statSync } from 'node:fs'
import { dirname, extname } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { printResult } from '../output/command-result-output'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { isLocalEnvironmentSelector, LOCAL_ENVIRONMENT } from '../hosts/local-environment-selector'
import { getBrowserCommandTarget, remoteHostFlags } from './browser-command-target'

const MAX_FPS = 60

type RecordStartResult = { path: string; fps: number }
type RecordStopResult = { path: string; fps: number; frames: number }

export const BROWSER_RECORD_HANDLERS: Record<string, CommandHandler> = {
  'record start': async ({ flags, client, cwd, json }) => {
    const page = requireRecordPage(flags, client)
    const command = buildRecordStartCommand(flags, cwd, client.isRemote)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<RecordStartResult>('browser.exec', { command, ...target })
    const stop = buildRecordStopHint(target.page ?? page, flags, client)
    printResult(
      result,
      json,
      (v) =>
        `Recording at ${v.fps} fps to ${v.path}${client.isRemote ? ' on the Orca host' : ''}. Run ${stop} to save it.`
    )
  },
  'record stop': async ({ flags, client, cwd, json }) => {
    requireRecordPage(flags, client)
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
      sizeBytes: client.isRemote ? undefined : localFileSize(path)
    }
    printResult({ ...response, result }, json, (v) => {
      const size = v.sizeBytes === undefined ? '' : `, ${Math.ceil(v.sizeBytes / 1024)} KB`
      return `Saved ${v.path}${client.isRemote ? ' on the Orca host' : ''} (${v.durationSeconds}s${size})`
    })
  }
}

function buildRecordStartCommand(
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
  // An empty value, like an unset shell variable, must fail rather than record at the default.
  getPresentStringFlag(flags, 'fps')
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

// The take lives in one page's agent-browser session, and a worktree's routed tab can change between
// calls, so both commands name the page rather than let the routing pick one.
function requireRecordPage(
  flags: Map<string, string | boolean>,
  client: Pick<RuntimeClient, 'isRemote' | 'environmentSelector'>
): string {
  const page = getPresentStringFlag(flags, 'page')
  if (page !== undefined) {
    return page
  }
  throw new RuntimeClientError(
    'invalid_argument',
    'record start and record stop need --page <browserPageId>, so the stop reaches the tab that is recording. Nothing was sent.',
    {
      nextSteps: [
        `Find the page with \`orca tab list${hostFlags(flags, client)} --json\` and pass its browserPageId as --page to both commands.`
      ]
    }
  )
}

function buildRecordStopHint(
  page: string,
  flags: Map<string, string | boolean>,
  client: Pick<RuntimeClient, 'isRemote' | 'environmentSelector'>
): string {
  return `orca record stop --page ${quoteCliCommandArgument(page)}${hostFlags(flags, client)}`
}

// An explicit local choice leaves the client no selector, yet must still win over an ambient remote one.
function hostFlags(
  flags: Map<string, string | boolean>,
  client: Pick<RuntimeClient, 'isRemote' | 'environmentSelector'>
): string {
  return isLocalEnvironmentSelector(flags.get('environment'))
    ? ` --environment ${LOCAL_ENVIRONMENT}`
    : remoteHostFlags(client)
}

// The take is already saved, so a failed lookup only drops the size.
function localFileSize(path: string): number | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false })?.size
  } catch {
    return undefined
  }
}

// parseShellArgs has no escapes, so an apostrophe has to sit in its own double quotes.
function quoteForParseShellArgs(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`
}
