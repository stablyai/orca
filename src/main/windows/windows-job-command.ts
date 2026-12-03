import { statSync } from 'node:fs'
import { win32 } from 'node:path'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { resolveSpawn } from '@orca/process-host/spawn-resolution'
import {
  isCmdInterpretedProgram,
  quoteWindowsArgumentLikeLibuv
} from '@orca/process-host/windows-command-line'

export type WindowsJobInterpreters = {
  ambient?: string
  system: string
}

function absoluteExecutable(value: string | undefined): string | undefined {
  if (
    !value ||
    /[\0\r\n"]/.test(value) ||
    !/\.exe$/i.test(value) ||
    !/^(?:[a-z]:[/\\]|\\\\[^?.\\][^\\]*\\[^\\]+\\)/i.test(value)
  ) {
    return undefined
  }
  return win32.normalize(value)
}

function explicitInterpreter(env: NodeJS.ProcessEnv): string | undefined {
  const values = Object.keys(env)
    .filter((key) => key.toUpperCase() === 'COMSPEC' && env[key] !== undefined)
    .map((key) => absoluteExecutable(env[key]))
  const first = values[0]
  return first && values.every((value) => value?.toUpperCase() === first.toUpperCase())
    ? first
    : undefined
}

function isFile(file: string): boolean {
  try {
    return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false
  } catch {
    return false
  }
}

export function resolveWindowsJobCommand(
  spec: ProcessSpec,
  interpreters: WindowsJobInterpreters,
  fileExists = isFile
): { file: string; line: string; env: NodeJS.ProcessEnv; exactApplication: boolean } | null {
  const original = spec.env ?? {}
  const batch = isCmdInterpretedProgram(spec.program)
  // An empty ComSpec keeps shared shim and argv handling without selecting its default interpreter.
  const resolved = resolveSpawn(
    batch ? { ...spec, env: { ...original, ComSpec: '' } } : spec,
    'win32'
  )
  const exactApplication = batch && resolved.options.windowsVerbatimArguments === true
  const file = exactApplication
    ? [
        explicitInterpreter(original),
        absoluteExecutable(interpreters.ambient),
        absoluteExecutable(interpreters.system)
      ].find((candidate) => candidate !== undefined && fileExists(candidate))
    : resolved.file
  if (file === undefined) {
    return null
  }

  // The canonical key is only for resolveSpawn. Preserve the caller's child environment and shim updates.
  const env = { ...resolved.options.env }
  if (batch) {
    if (Object.hasOwn(original, 'ComSpec')) {
      env.ComSpec = original.ComSpec
    } else {
      delete env.ComSpec
    }
  }
  const argv = [file, ...resolved.args]
  if (argv.some((arg) => arg.includes('\0')) || spec.cwd?.includes('\0')) {
    throw new Error('Invalid Windows argv or cwd')
  }
  const line = resolved.options.windowsVerbatimArguments
    ? [exactApplication ? quoteWindowsArgumentLikeLibuv(file) : file, ...resolved.args].join(' ')
    : argv.map(quoteWindowsArgumentLikeLibuv).join(' ')
  return { file, line, env, exactApplication }
}
