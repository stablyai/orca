import { detectShellKindForExecutable, executableStem } from './antigravity-hook-shell-syntax'

const SCRIPT_INTERPRETERS = new Set(
  'node python sh bash zsh dash ash ksh mksh ruby perl bun deno'.split(' ')
)
const PYTHON_VERSIONED_NAME = /^pythonw?(?:\d+(?:\.\d+)*t?)?$/
const POSIX_SHELL_O_FLAG = /^[-+][A-Za-z]*o$/
const PLUS_OPTION_FLAG = /^\+[A-Za-z]+$/

const INTERPRETER_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  node: new Set(
    '-r -C --require --import --loader --experimental-loader --conditions --env-file --env-file-if-exists --input-type --title --redirect-warnings --diagnostic-dir --heapsnapshot-signal --cpu-prof-dir --cpu-prof-name --cpu-prof-interval --heap-prof-dir --heap-prof-name --heap-prof-interval --inspect-publish-uid --max-http-header-size --dns-result-order --trace-event-categories --trace-event-file-pattern --report-directory --report-filename --report-signal --test-name-pattern --test-reporter --test-reporter-destination --test-shard --test-concurrency --watch-path --v8-pool-size --icu-data-dir --openssl-config --tls-cipher-list --use-largepages --unhandled-rejections --disable-proto --es-module-specifier-resolution --experimental-specifier-resolution --experimental-policy --policy-integrity --allow-fs-read --allow-fs-write'.split(
      ' '
    )
  ),
  python: new Set('-W -X --check-hash-based-pycs'.split(' ')),
  ruby: new Set('-I -r -C -E -F --encoding --external-encoding --internal-encoding'.split(' ')),
  perl: new Set(['-I']),
  bun: new Set(
    '-r --preload -c --config --cwd --env-file --conditions --define --loader --port --filter'.split(
      ' '
    )
  ),
  deno: new Set(
    '-c --config --import-map --lock --env-file --location --seed --v8-flags --cert --ext --node-modules-dir -P --permission-set'.split(
      ' '
    )
  ),
  bash: new Set(['--rcfile', '--init-file'])
}

const INLINE_CODE_FLAG_PATTERNS: Record<string, RegExp> = {
  python: /^-[bBdEiIOPqRsSuv]*[cm]/,
  node: /^(?:--(?:eval|print)(?:=|$)|-[ep])/,
  bun: /^(?:--(?:eval|print)(?:=|$)|-[ep])/,
  ruby: /^-[adlnpsvw]*e/,
  perl: /^-[aAclnpsStTuUvwW]*[eE]/,
  deno: /^eval$/,
  sh: /^-[A-Za-z]*s$/,
  bash: /^-[A-Za-z]*s$/,
  zsh: /^-[A-Za-z]*s$/,
  dash: /^-[A-Za-z]*s$/,
  ash: /^-[A-Za-z]*s$/,
  ksh: /^-[A-Za-z]*s$/,
  mksh: /^-[A-Za-z]*s$/
}

function normalizeInterpreterStem(executable: string): string {
  const stem = executableStem(executable)
  return PYTHON_VERSIONED_NAME.test(stem) ? 'python' : stem
}

function isScriptInterpreter(executable: string): boolean {
  return SCRIPT_INTERPRETERS.has(normalizeInterpreterStem(executable))
}

function isInlineCodeFlag(executable: string | undefined, token: string): boolean {
  return executable
    ? (INLINE_CODE_FLAG_PATTERNS[normalizeInterpreterStem(executable)]?.test(token) ?? false)
    : false
}

function isInterpreterValueFlag(executable: string | undefined, token: string): boolean {
  if (!executable) {
    return false
  }
  const stem = normalizeInterpreterStem(executable)
  if (INTERPRETER_VALUE_FLAGS[stem]?.has(token)) {
    return true
  }
  return detectShellKindForExecutable(executable) === 'posix' && POSIX_SHELL_O_FLAG.test(token)
}

function isInterpreterOptionToken(executable: string | undefined, token: string): boolean {
  if (token.startsWith('-')) {
    return true
  }
  return (
    executable !== undefined &&
    detectShellKindForExecutable(executable) === 'posix' &&
    PLUS_OPTION_FLAG.test(token)
  )
}

export type InterpreterArgState = {
  executable: string | undefined
  expectingScript: boolean
  canConsumeRunSubcommand: boolean
  skippingOptionValue: boolean
  optionsEnded: boolean
}

export function createInterpreterArgState(executable: string | undefined): InterpreterArgState {
  const stem = executable ? normalizeInterpreterStem(executable) : ''
  return {
    executable,
    expectingScript: executable ? isScriptInterpreter(executable) : false,
    canConsumeRunSubcommand: stem === 'bun' || stem === 'deno',
    skippingOptionValue: false,
    optionsEnded: false
  }
}

export function stepInterpreterArg(
  state: InterpreterArgState,
  token: string
): 'consume-script' | 'skip' {
  if (!state.expectingScript) {
    return 'skip'
  }
  if (state.skippingOptionValue) {
    state.skippingOptionValue = false
    return 'skip'
  }
  if (!state.optionsEnded) {
    if (token === '--') {
      state.optionsEnded = true
      return 'skip'
    }
    if (isInlineCodeFlag(state.executable, token)) {
      state.expectingScript = false
      return 'skip'
    }
    if (isInterpreterValueFlag(state.executable, token)) {
      state.skippingOptionValue = true
      return 'skip'
    }
    if (state.canConsumeRunSubcommand && token === 'run') {
      state.canConsumeRunSubcommand = false
      return 'skip'
    }
    if (isInterpreterOptionToken(state.executable, token)) {
      return 'skip'
    }
  }
  state.expectingScript = false
  state.canConsumeRunSubcommand = false
  return 'consume-script'
}
