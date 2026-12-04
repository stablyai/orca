import { open } from 'node:fs/promises'

export type StartupFailureDiagnosisContext = {
  command: string
  exitCode: number | null
  signal: NodeJS.Signals | null
  stdoutOutput: string | null
  lastStderrLine: string | null
}

const MAX_LOG_READ_BYTES = 64 * 1024
const EQUINOX_LOG_FILE_RE =
  /An error has occurred\.\s+See the log file\s+([^\r\n]+?configuration[\\/][^\\/\r\n]+?\.log)\.?/i
const INLINE_LOG_FILE_RE = /((?:[A-Za-z]:[\\/]|\/)[^\r\n]*?configuration[\\/][^\\/\r\n]+?\.log)\b/i
const JAVA_VERSION_RE = /^java\.version=([0-9][0-9A-Za-z._+-]*)[ \t]*\r?$/m
const REQUIRED_JAVASE_RE = /\(osgi\.ee=JavaSE\)\(version=([0-9]+)(?:\.[0-9]+)*\)/

export function extractJdtlsLogPath(text: string | null, allowInline = false): string | null {
  if (!text) {
    return null
  }
  const match =
    EQUINOX_LOG_FILE_RE.exec(text) ?? (allowInline ? INLINE_LOG_FILE_RE.exec(text) : null)
  return match?.[1]?.trim() || null
}

async function readLogHead(logPath: string): Promise<string | null> {
  let handle
  try {
    handle = await open(logPath, 'r')
    const buffer = Buffer.alloc(MAX_LOG_READ_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, MAX_LOG_READ_BYTES, 0)
    return buffer.subarray(0, bytesRead).toString('utf-8')
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export async function diagnoseJdtlsStartupFailure(
  context: StartupFailureDiagnosisContext
): Promise<string | null> {
  // Windows jdtls.bat ends with `pause`, which masks Java's exit code 13 as 0.
  const allowInline = context.exitCode === 13
  const logPaths = new Set(
    [
      extractJdtlsLogPath(context.stdoutOutput, allowInline),
      extractJdtlsLogPath(context.lastStderrLine, allowInline)
    ].filter((logPath): logPath is string => logPath !== null)
  )
  // stdout comes first; fall back to the stderr log when the first one cannot be read or explained.
  for (const logPath of logPaths) {
    const diagnosis = await diagnoseFromLog(logPath)
    if (diagnosis) {
      return diagnosis
    }
  }
  return null
}

async function diagnoseFromLog(logPath: string): Promise<string | null> {
  const content = await readLogHead(logPath)
  if (!content) {
    return null
  }
  const runningJava = JAVA_VERSION_RE.exec(content)?.[1]?.trim()
  const requiredMajor = REQUIRED_JAVASE_RE.exec(content)?.[1]?.trim()
  if (!runningJava || !requiredMajor) {
    return null
  }
  return `jdtls requires Java ${requiredMajor}+, but is running on Java ${runningJava} (set JAVA_HOME)`
}
