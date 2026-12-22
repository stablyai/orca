import { getCommandTokenPathBasename } from '../../shell/command-resolution/command-token-scanner'
import { readCodexEnvOptions, type CodexCommandWord } from './codex-profile-env'
import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'

/** The launch choice that names a Codex config profile (`codex --profile <name>`). */
export const CODEX_PROFILE_SESSION_OPTION_ID = 'profile'
export const CODEX_PROFILE_HOME_BINDING_OPTION_ID = 'codexProfileHomeBinding'
export const CODEX_PROFILE_HOME_BINDING_ENV = 'ORCA_CODEX_PROFILE_HOME_BINDING'

const CODEX_PROFILE_FILE_SUFFIX = '.config.toml'
const CODEX_PROFILE_FLAGS = ['-p', '--profile']

/** Names come from file names and land in argv and paths, so only plain names pass. */
export function isCodexProfileName(name: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes('..') && !name.endsWith('.')
  )
}

/** The profile a `<name>.config.toml` file in a Codex home defines, or null for any other file. */
export function codexProfileNameFromFileName(fileName: string): string | null {
  if (!fileName.endsWith(CODEX_PROFILE_FILE_SUFFIX)) {
    return null
  }
  const name = fileName.slice(0, -CODEX_PROFILE_FILE_SUFFIX.length)
  return isCodexProfileName(name) ? name : null
}

/** Why both the terminal and chat paths refuse: Codex would run on its default provider. */
export function codexProfileMissingMessage(profile: string, file: string): string {
  return `Codex profile "${profile}" was not found: ${file} is not a file. Orca did not start Codex, because Codex would run on its default provider instead. Add the profile file to that Codex home, or start the tab without the profile.`
}

export function codexProfileInvalidMessage(profile: string): string {
  return `Codex profile "${profile}" is not a valid profile name. Orca did not start Codex.`
}

export function codexProfileFileName(name: string): string {
  return `${name}${CODEX_PROFILE_FILE_SUFFIX}`
}

/** Every profile argv tokens name, in order, up to the first `--`. */
export function codexProfilesInArgs(tokens: readonly string[]): string[] {
  const profiles: string[] = []
  for (let index = 0; index < tokens.length && tokens[index] !== '--'; index += 1) {
    const token = tokens[index]
    const joined = CODEX_PROFILE_FLAGS.find((flag) => token.startsWith(`${flag}=`))
    if (CODEX_PROFILE_FLAGS.includes(token)) {
      index += 1
      profiles.push(tokens[index] ?? '')
    } else if (joined) {
      profiles.push(token.slice(joined.length + 1))
    } else if (/^-p[^-]/.test(token)) {
      // Codex also reads `-plocal` as `-p local`.
      profiles.push(token.slice(2))
    }
  }
  return profiles
}

export function isCodexExecutable(token: string | undefined): boolean {
  const basename = token?.split(/[\\/]/).pop()?.toLowerCase()
  return basename !== undefined && /^codex(?:\.(?:exe|cmd|bat|ps1))?$/.test(basename)
}

export type CodexCommand = {
  args: string[]
  home?: string | null
  cwdChanged: boolean
  /** A leading `CODEX_HOME=` assignment: its literal value, or null when the shell would change it. */
  codexHome?: string | null
}

/** The arguments of each Codex command in a launch line. Another program's words, such as
 *  `nix-shell -p codex`, are not Codex's, so they never name a profile. */
export function codexCommandArgs(
  command: string,
  shell: AgentStartupShell,
  inheritedCodexHome?: string
): CodexCommand[] {
  const line = tokenizeStartupCommand(command, shell, true)
  // shortcut: a line Orca cannot tokenize names no profile it built; check it once such lines carry one.
  if (!line.ok) {
    return []
  }
  const commands: CodexCommand[] = []
  type Variable = { local: string | null | undefined; exported: boolean | null }
  let homeState: Variable = { local: undefined, exported: true }
  let codexState: Variable = {
    local: inheritedCodexHome,
    exported: inheritedCodexHome !== undefined
  }
  const visible = (state: Variable, absent: string | null | undefined) =>
    state.exported === null ? null : state.exported ? state.local : absent
  const literal = ({ text, expanded }: { text: string; expanded: boolean }) => {
    const value = text.slice(text.indexOf('=') + 1)
    return expanded || value.startsWith('~') ? null : value
  }
  let cwdChanged = false
  let foreground: { homeState: Variable; codexState: Variable; cwdChanged: boolean } | undefined
  let words: CodexCommandWord[] = []
  let previous = ''
  const powershellEnvAssignment = (
    word: CodexCommandWord,
    complete: boolean
  ): { key: 'HOME' | 'CODEX_HOME'; value: string | null } | null => {
    const match = /^\$env:(HOME|CODEX_HOME)=/i.exec(word.text)
    if (!match) {
      return null
    }
    const key = match[1].toUpperCase() === 'HOME' ? 'HOME' : 'CODEX_HOME'
    const raw = word.raw ?? ''
    const prefix = new RegExp(`^\\$env:${key}=`, 'i').exec(raw)
    const rawValue = prefix ? raw.slice(prefix[0].length) : ''
    const literal =
      complete && /^'(?:[^']|'')*'$/.test(rawValue) ? word.text.slice(match[0].length) : null
    return { key, value: literal }
  }
  const endCommand = (next = ''): void => {
    if (!words.length) {
      return
    }
    const conditional = previous === '&&' || previous === '||'
    const isolated = previous === '|' || next === '|'
    const listContinues = next === '&&' || next === '||' || next === '|'
    if (shell === 'posix' && !foreground && (listContinues || next === '&')) {
      foreground = { homeState: { ...homeState }, codexState: { ...codexState }, cwdChanged }
    }
    previous = next
    const exporting = shell === 'posix' && words[0]?.text === 'export'
    const unsetting = shell === 'posix' && words[0].text === 'unset'
    let head = exporting || unsetting ? 1 : 0
    let options = ''
    while ((exporting || unsetting) && words[head]?.text.startsWith('-')) {
      const option = words[head++].text
      if (option === '--') {
        break
      }
      options += option.slice(1)
    }
    const operand = head
    let home = visible(homeState, null)
    let codexHome = visible(codexState, '')
    const readAssignments = (pattern: RegExp): void => {
      while (head < words.length && pattern.test(words[head].text)) {
        const word = words[head++]
        if (word.text.startsWith('CODEX_HOME=')) {
          codexHome = literal(word)
        } else if (word.text.startsWith('HOME=')) {
          home = literal(word)
        }
      }
    }
    readAssignments(/^[A-Za-z_]\w*=/)
    const envWrapped =
      shell === 'posix' &&
      !exporting &&
      !unsetting &&
      getCommandTokenPathBasename(words[head]?.text ?? '') === 'env'
    let commandCwdChanged = cwdChanged
    if (envWrapped) {
      const env = readCodexEnvOptions(words, head + 1, { home, codexHome, cwdChanged })
      head = env.head
      home = env.home
      codexHome = env.codexHome
      commandCwdChanged = env.cwdChanged
      readAssignments(/=/)
    }
    if (shell === 'posix' && !envWrapped && (exporting || unsetting || head === words.length)) {
      const valid = exporting ? /^[np]*$/.test(options) : /^[vn]*$/.test(options)
      if (!isolated && valid) {
        for (const word of words.slice(operand)) {
          const key = word.text.split('=', 1)[0]
          const state = key === 'HOME' ? homeState : key === 'CODEX_HOME' ? codexState : null
          if (!state) {
            continue
          }
          if (conditional) {
            state.local = null
            if (exporting || unsetting) {
              state.exported = null
            }
          } else if (unsetting) {
            state.local = undefined
            state.exported = false
          } else {
            if (word.text.includes('=')) {
              state.local = literal(word)
            }
            if (exporting) {
              state.exported = !options.includes('n')
            }
          }
        }
      }
    } else if (shell === 'cmd' && words[head]?.text.toLowerCase() === 'set') {
      const assignment = words[head + 1]
      const equals = assignment?.text.indexOf('=') ?? -1
      if (assignment && equals > 0) {
        const key = assignment.text.slice(0, equals).toUpperCase()
        const value = assignment.expanded ? null : assignment.text.slice(equals + 1)
        if (key === 'HOME') {
          homeState = { local: value, exported: true }
        } else if (key === 'CODEX_HOME') {
          codexState = { local: value, exported: true }
        }
      } else if (words.some(({ text }) => /(?:^|[^A-Za-z])HOME(?:=|$)/i.test(text))) {
        homeState = { local: null, exported: true }
        if (words.some(({ text }) => /(?:^|[^A-Za-z])CODEX_HOME(?:=|$)/i.test(text))) {
          codexState = { local: null, exported: true }
        }
      } else if (words.some(({ text }) => /(?:^|[^A-Za-z])CODEX_HOME(?:=|$)/i.test(text))) {
        codexState = { local: null, exported: true }
      }
    } else if (head < words.length && isCodexExecutable(words[head].text)) {
      const args = words.slice(head + 1)
      commands.push({
        args: args.map((word) => word.text),
        cwdChanged: commandCwdChanged,
        home,
        ...(codexHome === undefined ? {} : { codexHome })
      })
    } else if (
      !envWrapped &&
      !isolated &&
      /^(cd|chdir|pushd|popd|set-location|push-location|pop-location)$/i.test(
        words[head]?.text ?? ''
      )
    ) {
      cwdChanged = true
    } else if (shell === 'powershell') {
      // PowerShell can change the process environment with assignments and provider commands.
      for (const word of words) {
        const assignment = powershellEnvAssignment(word, words.length === 1)
        if (assignment) {
          const state = assignment.key === 'HOME' ? homeState : codexState
          state.local = assignment.value
          state.exported = true
          continue
        }
        if (/(?:^|[${])env:HOME(?:$|[}=])/i.test(word.text)) {
          homeState = { local: null, exported: true }
        }
        if (/(?:^|[${])env:CODEX_HOME(?:$|[}=])/i.test(word.text)) {
          codexState = { local: null, exported: true }
        }
      }
    }
    if (next === '&' && foreground) {
      homeState = foreground.homeState
      codexState = foreground.codexState
      cwdChanged = foreground.cwdChanged
    }
    if (!listContinues) {
      foreground = undefined
    }
    words = []
  }
  for (const [index, token] of line.tokens.entries()) {
    const span = line.spans[index]
    if (index && command.slice(line.spans[index - 1].end, span.start).includes('\n')) {
      endCommand()
    }
    if (span.commandSeparator) {
      endCommand(token)
    } else {
      words.push({
        text: token,
        expanded: span.shellExpands,
        raw: command.slice(span.start, span.end)
      })
    }
  }
  endCommand()
  return commands
}
