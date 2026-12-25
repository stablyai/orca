import { writeFile } from 'node:fs/promises'
import { assertHostCapability } from '../accounts/host-sign-in-driver'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { toWslCallerPath } from '../hosts/wsl-caller-distro'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { writeCliScreenshotTempFile } from '../screenshots/cli-screenshot-temp-file'
import { refuseForwardedShell } from '../slack/slack-action-files'
import {
  EMULATOR_CAPTURE_CHUNK_BYTES,
  type EmulatorCaptureChunk,
  type EmulatorCaptureHandle
} from '../../shared/emulator/emulator-capture'
import { parseEmulatorUrl } from '../../shared/emulator/emulator-url'
import { EMULATOR_DEVICE_ACTIONS_CAPABILITY } from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getEmulatorCommandTarget } from './emulator-command-target'

const EMULATOR_SCREENSHOT_TEMP_DIR = {
  envVar: 'ORCA_EMULATOR_SCREENSHOT_TMPDIR',
  dirName: 'orca-emulator-screenshots'
}
const SCREENSHOT_TIMEOUT_MS = 120_000

function assertHostRunsAction(ctx: HandlerContext, command: string): Promise<void> {
  return assertHostCapability(
    ctx,
    EMULATOR_DEVICE_ACTIONS_CAPABILITY,
    `The Orca running these emulators is too old for \`emulator ${command}\`. Update Orca there and try again.`
  )
}

// Paged: a full-resolution screenshot can exceed what a paired host may send in one reply.
async function readCapture(
  client: HandlerContext['client'],
  { captureId, byteLength }: EmulatorCaptureHandle
): Promise<Buffer> {
  const chunks: Buffer[] = []
  for (let offset = 0; offset < byteLength;) {
    const { result } = await client.call<EmulatorCaptureChunk>('emulator.readCapture', {
      captureId,
      offset,
      length: EMULATOR_CAPTURE_CHUNK_BYTES
    })
    if (result.bytesRead <= 0) {
      break
    }
    chunks.push(Buffer.from(result.contentBase64, 'base64'))
    offset += result.bytesRead
  }
  const bytes = Buffer.concat(chunks)
  if (bytes.length !== byteLength) {
    throw new RuntimeClientError('runtime_error', 'The screenshot arrived incomplete. Try again.')
  }
  return bytes
}

export const EMULATOR_DEVICE_ACTION_HANDLERS: Record<string, CommandHandler> = {
  'emulator shake': async (ctx) => {
    const target = await getEmulatorCommandTarget(ctx.flags, ctx.cwd, ctx.client)
    await assertHostRunsAction(ctx, 'shake')
    const res = await ctx.client.call('emulator.button', { name: 'shake', ...target })
    printResult(res, ctx.json, () => 'Shook the device')
  },
  'emulator open-url': async (ctx) => {
    const url = parseEmulatorUrl(getRequiredStringFlag(ctx.flags, 'url'))
    if (!url) {
      throw new RuntimeClientError(
        'invalid_argument',
        '<url> must be a full link with a scheme and no spaces, such as https://example.com or myapp://path'
      )
    }
    const target = await getEmulatorCommandTarget(ctx.flags, ctx.cwd, ctx.client)
    await assertHostRunsAction(ctx, 'open-url')
    const res = await ctx.client.call('emulator.openUrl', { url, ...target })
    printResult(res, ctx.json, () => `Opened ${url}`)
  },
  'emulator screenshot': async (ctx) => {
    // The file is for whoever ran this, and a forwarded shell's files are out of reach here.
    refuseForwardedShell()
    const out = getPresentNonBlankStringFlag(ctx.flags, 'out')
    const target = await getEmulatorCommandTarget(ctx.flags, ctx.cwd, ctx.client)
    await assertHostRunsAction(ctx, 'screenshot')
    const res = await ctx.client.call<EmulatorCaptureHandle>('emulator.screenshot', target, {
      timeoutMs: SCREENSHOT_TIMEOUT_MS
    })
    const bytes = await readCapture(ctx.client, res.result)
    let saved: { path: string; expiresAt?: string }
    if (out) {
      const path = resolveCallerFilePath(out, ctx.cwd)
      await writeFile(path, bytes)
      saved = { path: toWslCallerPath(path) }
    } else {
      saved = writeCliScreenshotTempFile(
        EMULATOR_SCREENSHOT_TEMP_DIR,
        res.id,
        bytes.toString('base64'),
        'png'
      )
    }
    printResult(
      { ...res, result: { ...saved, byteLength: bytes.length } },
      ctx.json,
      ({ path }) => `Saved screenshot to ${path}`
    )
  }
}
