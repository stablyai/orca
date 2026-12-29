import { open, stat } from 'node:fs/promises'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import {
  CheckpointCard,
  MAX_CHECKPOINT_BYTES,
  type CheckpointRead,
  type CheckpointHistory,
  type CheckpointReceipt
} from '#shared/rpc-contract/workspaces/worktree-checkpoint'
import {
  getRequiredStringFlag,
  getPresentNonBlankStringFlag,
  getOptionalPositiveIntegerFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}
async function readCard(fileName: string, cwd: string): Promise<CheckpointCard> {
  if (process.env.ORCA_CLI_CWD && !getWslCallerDistro(cwd)) {
    throw new RuntimeClientError(
      'invalid_environment',
      'Run --file on the machine containing the card. Use --environment to select the destination runtime.'
    )
  }
  const path = resolveCallerFilePath(fileName, cwd)
  // Opening a pipe would block before the first read.
  if (!(await stat(path)).isFile()) {
    invalid('Expected a regular file for --file')
  }
  const file = await open(path, 'r')
  let value: unknown
  try {
    const bytes = Buffer.alloc(MAX_CHECKPOINT_BYTES + 1)
    let size = 0
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size)
      if (!bytesRead) {
        break
      }
      size += bytesRead
    }
    if (size > MAX_CHECKPOINT_BYTES) {
      invalid('Checkpoint file exceeds 64 KiB')
    }
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)))
    } catch {
      invalid('Expected a UTF-8 JSON checkpoint file')
    }
  } finally {
    await file.close()
  }
  const result = CheckpointCard.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    invalid(
      `Invalid checkpoint ${issue.path.join('.') || 'card'}: ${issue.code === 'unrecognized_keys' ? 'unknown field' : issue.message}`
    )
  }
  return result.data
}
function numberFlag(flags: HandlerContext['flags'], key: string) {
  if (!flags.has(key)) {
    return undefined
  }
  getPresentNonBlankStringFlag(flags, key)
  const value = getOptionalPositiveIntegerFlag(flags, key)
  if (!Number.isSafeInteger(value)) {
    invalid(`Invalid integer for --${key}`)
  }
  return value
}
async function target({ flags, cwd, client }: HandlerContext) {
  const series = getPresentNonBlankStringFlag(flags, 'series')
  const all = flags.get('all') === true
  if (Number(flags.has('worktree')) + Number(!!series) + Number(all) !== 1) {
    invalid(
      'Select exactly one checkpoint target. Use --worktree, --series or (for history only) --all.'
    )
  }
  if (all) {
    return { all: true }
  }
  if (series) {
    return { series }
  }
  return { worktree: await getRequiredWorktreeSelector(flags, 'worktree', cwd, client) }
}
async function run<T>(ctx: HandlerContext, method: string, params: unknown) {
  try {
    const reply = await ctx.client.call<T>(method, params)
    printResult(reply, ctx.json, (value) => JSON.stringify(value, null, 2))
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        error.code,
        'Update the selected Orca runtime to use workspace checkpoints.'
      )
    }
    throw error
  }
}
export const CHECKPOINT_HANDLERS: Record<string, CommandHandler> = {
  'worktree checkpoint get': async (ctx) =>
    run<CheckpointRead>(ctx, 'worktree.checkpoint.get', {
      ...(await target(ctx)),
      version: numberFlag(ctx.flags, 'version')
    }),
  'worktree checkpoint history': async (ctx) => {
    const limit = numberFlag(ctx.flags, 'limit')
    if (limit && limit > 100) {
      invalid('--limit must be between 1 and 100')
    }
    await run<CheckpointHistory>(ctx, 'worktree.checkpoint.history', {
      ...(await target(ctx)),
      limit,
      before:
        ctx.flags.get('all') === true
          ? getPresentNonBlankStringFlag(ctx.flags, 'before')
          : numberFlag(ctx.flags, 'before')
    })
  },
  'worktree checkpoint set': async (ctx) => {
    const { flags, cwd } = ctx
    const ifRevision = getRequiredStringFlag(flags, 'if-revision')
    const file = getPresentNonBlankStringFlag(flags, 'file')
    const fromVersion = numberFlag(flags, 'from-version')
    if (!!file === !!fromVersion) {
      invalid('Provide exactly one of --file or --from-version')
    }
    const input = file ? { card: await readCard(file, cwd) } : { fromVersion }
    await run<CheckpointReceipt>(ctx, 'worktree.checkpoint.set', {
      ...(await target(ctx)),
      ifRevision,
      ...input
    })
  }
}
