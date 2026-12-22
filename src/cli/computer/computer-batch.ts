import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  COMPUTER_BATCH_REQUEST_TIMEOUT_MS,
  type ComputerBatchRequest,
  type ComputerBatchResult,
  type ComputerBatchStep,
  type ComputerCancelRunResult
} from '#shared/computer/computer-batch-types'
import {
  getOptionalImageFormatFlag,
  getOptionalNonNegativeIntegerFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentNonNegativeIntegerFlag
} from '../arguments/flags'
import { decodeInputText, readStdin } from '../arguments/flag-or-stdin-payload'
import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeClientError } from '../runtime/connection/types'
import { writeCliScreenshotTempFile } from '../screenshots/cli-screenshot-temp-file'
import { getBrowserWorktreeSelector } from '../workspace-selection/workspace-selector'
import { errorMessage } from '#shared/errors/error-message'
import { batchMayStillRun } from './computer-batch-stop'
import { formatComputerBatchResult } from './computer-batch-format'

const SCREENSHOT_TEMP_DIR = {
  envVar: 'ORCA_COMPUTER_SCREENSHOT_TMPDIR',
  dirName: 'orca-computer-use'
}

async function readStepsInput(flags: Map<string, string | boolean>): Promise<unknown> {
  const inline = getOptionalStringFlag(flags, 'steps')
  const file = getOptionalStringFlag(flags, 'steps-file')
  if ((inline === undefined) === (file === undefined)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass the steps as --steps <json>, --steps - (stdin) or --steps-file <path>'
    )
  }
  const text =
    file !== undefined
      ? decodeInputText(await readFile(file), file)
      : inline === '-'
        ? await readStdin('steps')
        : (inline ?? '')
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `The steps are not valid JSON: ${errorMessage(error)}`
    )
  }
}

/** Moves an inline batch screenshot into a temp file, as the single-action commands do. */
export function saveComputerBatchImage(
  response: RuntimeRpcSuccess<ComputerBatchResult>
): RuntimeRpcSuccess<ComputerBatchResult> {
  const image = response.result.state?.image
  if (!response.result.state || !image?.data) {
    return response
  }
  try {
    const { path } = writeCliScreenshotTempFile(
      SCREENSHOT_TEMP_DIR,
      response.id,
      image.data,
      image.format === 'jpeg' ? 'jpg' : 'png'
    )
    return {
      ...response,
      result: {
        ...response.result,
        state: { ...response.result.state, image: { ...image, data: undefined, path } }
      }
    }
  } catch (error) {
    // Why said: the human output prints an image only by its path, and running the batch again would repeat its steps.
    const imageNote = `Screenshot captured but not saved to a file: ${errorMessage(error)}`
    return {
      ...response,
      result: { ...response.result, state: { ...response.result.state, imageNote } }
    }
  }
}

export const COMPUTER_BATCH_HANDLERS: Record<string, CommandHandler> = {
  'computer run': async ({ flags, client, cwd, json }) => {
    const input = await readStepsInput(flags)
    // Why: the model may send just the list, or the whole request with its own app and `after`.
    const base: Partial<ComputerBatchRequest> = Array.isArray(input)
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime validates every step against its schema before running any.
        { steps: input as ComputerBatchStep[] }
      : input && typeof input === 'object'
        ? input
        : {}
    const session = getOptionalStringFlag(flags, 'session') ?? base.session
    const tree = getOptionalStringFlag(flags, 'tree')
    if (tree !== undefined && tree !== 'diff' && tree !== 'full' && tree !== 'none') {
      throw new RuntimeClientError('invalid_argument', '--tree must be diff, full or none')
    }
    const imageFormat = getOptionalImageFormatFlag(flags, 'image')
    const maxEdge = getOptionalPositiveIntegerFlag(flags, 'screenshot-max-edge')
    const windowId = getPresentNonNegativeIntegerFlag(flags, 'window-id')
    const settleMaxMs = getOptionalNonNegativeIntegerFlag(flags, 'settle-max-ms')
    const say = getOptionalStringFlag(flags, 'say')
    const app = getOptionalStringFlag(flags, 'app')
    const asked = base.after?.image
    // The size flag also applies to an image the JSON asked for.
    const image =
      imageFormat !== undefined
        ? { format: imageFormat, ...(maxEdge !== undefined ? { maxEdge } : {}) }
        : maxEdge !== undefined && asked
          ? { ...(typeof asked === 'object' ? asked : {}), maxEdge }
          : undefined
    const runId = base.runId ?? randomUUID()
    const request: ComputerBatchRequest = {
      ...base,
      steps: base.steps ?? [],
      runId,
      ...(session
        ? { session, worktree: undefined }
        : { worktree: base.worktree ?? (await getBrowserWorktreeSelector(flags, cwd, client)) }),
      ...(app !== undefined ? { app } : {}),
      ...(windowId !== undefined ? { windowId } : {}),
      ...(say !== undefined ? { say } : {}),
      ...(settleMaxMs !== undefined ? { settleMaxMs } : {}),
      ...(tree !== undefined || image !== undefined
        ? {
            after: {
              ...base.after,
              ...(tree !== undefined ? { tree } : {}),
              ...(image !== undefined ? { image } : {})
            }
          }
        : {})
    }
    // Ctrl-C stops the batch in the helper; the open request then returns what ran.
    const stop = (): void => {
      void client.call<ComputerCancelRunResult>('computer.cancelRun', { runId }).catch(() => {})
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      const response = saveComputerBatchImage(
        await client
          .call<ComputerBatchResult>('computer.runSteps', request, {
            timeoutMs: COMPUTER_BATCH_REQUEST_TIMEOUT_MS
          })
          .catch((error: unknown) => {
            // Why: a batch the caller gave up on must not go on, or run later when the user answers.
            if (batchMayStillRun(error)) {
              stop()
            }
            throw error
          })
      )
      if (json) {
        console.log(JSON.stringify(response, null, 2))
      } else {
        console.log(formatComputerBatchResult(request, response.result))
      }
      if (response.result.stoppedAt !== undefined || response.result.interrupted === 'user_stop') {
        process.exitCode = 1
      }
    } finally {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
  },
  'computer cancel': async ({ flags, client, json }) => {
    const runId = getOptionalStringFlag(flags, 'run')
    const response = await client.call<ComputerCancelRunResult>(
      'computer.cancelRun',
      runId ? { runId } : {}
    )
    if (json) {
      console.log(JSON.stringify(response, null, 2))
      return
    }
    console.log(response.result.cancelled ? 'Stopped the running batch.' : 'No batch was running.')
  },
  'computer mcp': async ({ flags, client }) => {
    const { runComputerMcpServer } = await import('./computer-mcp-server.js')
    await runComputerMcpServer({ client, session: getOptionalStringFlag(flags, 'session') })
  }
}
