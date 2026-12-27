import { app } from 'electron'
import { closeSync, fstatSync, openSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { isPermissionError } from '../../filesystem/permission-errors'
import { handleMainProcessPreflightFailure } from '../main-process-preflight-failure'

/** Every renderer delay-loads this at child init; without it each one dies with 0x80000003 before any page loads. */
const FFMPEG_FILE = 'ffmpeg.dll'
const RENDERER_RUNTIME_FILES = [FFMPEG_FILE] as const

async function probeFfmpegFile() {
  let file
  try {
    file = await open(join(dirname(process.execPath), FFMPEG_FILE), 'r')
  } catch (error) {
    if (isPermissionError(error)) {
      return 'access-denied'
    }
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? 'absent'
      : 'unknown'
  }
  try {
    const stat = await file.stat()
    if (!stat.isFile()) {
      return 'unknown'
    }
    return stat.size > 0 ? 'readable' : 'empty'
  } finally {
    await file.close()
  }
}

let sampledAfterExit = false

// A timeout cannot cancel open(), so even a crash loop leaves at most one outstanding probe.
export function sampleFfmpegFileAfterExitOnce() {
  if (sampledAfterExit) {
    return
  }
  sampledAfterExit = true
  return withTimeout(probeFfmpegFile(), 250, 'unknown')
}

function isReadableNonEmptyFile(path: string): boolean {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return false
  }
  try {
    return fstatSync(fd).size > 0
  } catch {
    return false
  } finally {
    closeSync(fd)
  }
}

/** First renderer runtime file beside the exe that is missing, empty, or locked, as an unfinished update leaves it. */
export function findUnusableRendererRuntimeFile(execPath: string): string | null {
  const exeDir = dirname(execPath)
  return RENDERER_RUNTIME_FILES.find((name) => !isReadableNonEmptyFile(join(exeDir, name))) ?? null
}

/** False once it has told the user to let an unfinished update complete; exiting also releases the installer's files. */
export function ensureWindowsRendererRuntimeFiles(isServeMode: boolean): boolean {
  if (process.platform !== 'win32' || !app.isPackaged || isServeMode) {
    return true
  }
  const fileName = findUnusableRendererRuntimeFile(process.execPath)
  if (!fileName) {
    return true
  }
  const message =
    `Orca's installation is incomplete: ${fileName} is missing, empty, or in use. ` +
    'If Orca is updating, wait for the installer to finish, then open Orca again. ' +
    'Otherwise, reinstall Orca.'
  console.error(`[startup] ${message}`)
  handleMainProcessPreflightFailure(new Error(message))
  return false
}
