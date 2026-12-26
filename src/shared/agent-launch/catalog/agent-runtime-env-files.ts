export const RUNTIME_ENV_FILE_FLAGS = new Set(['--env-file', '--env-file-if-exists'])

export type RuntimeEnvFileArgument = {
  argIndex: number
  path: string
  inline: boolean
}

/** Env-file options that precede the script target; null means the runtime argument list is malformed. */
export function collectRuntimeEnvFileArguments(
  args: readonly string[]
): RuntimeEnvFileArgument[] | null {
  const entries: RuntimeEnvFileArgument[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--') {
      break
    }
    if (RUNTIME_ENV_FILE_FLAGS.has(arg)) {
      const value = args[index + 1]
      if (!value || value === '--') {
        return null
      }
      entries.push({ argIndex: index + 1, path: value, inline: false })
      index += 1
      continue
    }
    const equals = arg.indexOf('=')
    if (equals > 0 && RUNTIME_ENV_FILE_FLAGS.has(arg.slice(0, equals))) {
      const value = arg.slice(equals + 1)
      if (!value) {
        return null
      }
      entries.push({ argIndex: index, path: value, inline: true })
    }
  }
  return entries
}

export function collectRuntimeEnvFilePaths(args: readonly string[]): string[] | null {
  return collectRuntimeEnvFileArguments(args)?.map((entry) => entry.path) ?? null
}
