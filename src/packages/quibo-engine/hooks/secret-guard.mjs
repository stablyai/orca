// Claude Code PreToolUse hook: refuses tool calls that would print environment values,
// a stored credential, or a file that holds them.
// A guard against accidents, not a sandbox. One file with no dependencies, so it also works alone:
// see docs/quibo/AGENT-SECRET-GUARD.md. Exit 2 is the only code Claude Code treats as a refusal.
import { readFileSync } from 'node:fs'

const MAX_DEPTH = 8

const SENSITIVE_NAME =
  /TOKEN|KEY|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|(?:^|_)(?:PAT|DSN)$|token|secret|password|passwd|passphrase|credential|api_?key|private_?key|access_?key/
const isSensitive = (name) => SENSITIVE_NAME.test(name)

const baseName = (text) => text.split(/[\\/]/).pop() ?? ''
const TEMPLATE = /\.(?:example|sample|template|dist|defaults|schema)$/i
/** `.env`, `.env.local`, shell profiles, and globs of them: files of `NAME=value` lines. */
const VALUES_FILE =
  /^(?:\.(?:envrc|env|zshrc|zshenv|zprofile|zlogin|bashrc|bash_profile|bash_login|profile)(?:$|[.\-_~*?[{])|\.(?:zsh|bash)[*?[]|config\.fish$)/i
/** Files that are a credential. `id_*.pub`, the public half of a key, is not. */
const CREDENTIAL_FILE = new RegExp(
  [
    String.raw`(?:^|/)[._]netrc$`,
    String.raw`(?:^|/)\.(?:git-credentials|pgpass)$`,
    String.raw`(?:^|/)(?:gh|(?:GitHub )?CLI)/hosts\.ya?ml$`,
    String.raw`(?:^|/)\.aws/credentials$`,
    String.raw`(?:^|/)\.docker/config\.json$`,
    String.raw`(?:^|/)id_(?:(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|\*)$`,
    String.raw`(?:^|/)\.ssh/(?:id_|\*)(?!.*\.pub$)[^/]*$`,
    // A project's .npmrc is ordinary configuration; the one in the home folder holds the login.
    String.raw`^(?:~|\$HOME|/(?:Users|home)/[^/]+|/root|[A-Z]:/Users/[^/]+)?/\.npmrc$`
  ].join('|'),
  'i'
)
const isCredentialFile = (text) => CREDENTIAL_FILE.test(text.replaceAll('\\', '/'))

function isValuesFile(text) {
  const name = baseName(text)
  return /^\/proc\/[^/]+\/environ$/.test(text) || (VALUES_FILE.test(name) && !TEMPLATE.test(name))
}

/**
 * Splits shell source into simple commands. Substitutions, subshells and heredocs are followed, so
 * a command inside one is found and quoted text is never mistaken for a command.
 */
function parseShell(source) {
  const commands = []
  let index = 0
  let heredocs = []

  const newWord = () => ({ text: '', names: [], files: [], started: false })

  /** `${#X}` and `${X:+set}` never print the value. */
  function parameter(body, word) {
    const match = /^(!?)([A-Za-z_]\w*)([\s\S]*)$/.exec(body)
    if (match && !/^:?\+/.test(match[3])) {
      word.names.push(match[2])
    }
    const rest = match ? match[3] : body
    if (/[$`]/.test(rest)) {
      const inner = parseShell(`: "${rest.replace(/"/g, '')}"`)
      commands.push(...inner.slice(0, -1))
      word.names.push(...(inner.at(-1)?.words.at(-1)?.names ?? []))
    }
  }

  function dollar(word) {
    const next = source[index + 1]
    if (next === '(' && source[index + 2] === '(') {
      const end = source.indexOf('))', index)
      index = end === -1 ? source.length : end + 2
    } else if (next === '(') {
      index += 2
      list(')')
    } else if (next === '{') {
      let depth = 1
      let end = index + 2
      for (; end < source.length && depth > 0; end++) {
        depth += source[end] === '{' ? 1 : source[end] === '}' ? -1 : 0
      }
      parameter(source.slice(index + 2, end - 1), word)
      index = end
    } else {
      const name = /^\$([A-Za-z_]\w*)/.exec(source.slice(index, index + 200))
      if (name) {
        word.names.push(name[1])
      }
      word.text += name ? name[0] : '$'
      index += name ? name[0].length : 1
    }
  }

  function backtick() {
    let inner = ''
    for (index++; index < source.length && source[index] !== '`'; index++) {
      if (source[index] === '\\' && /[`\\$]/.test(source[index + 1] ?? '')) {
        index++
      }
      inner += source[index]
    }
    index++
    commands.push(...parseShell(inner))
  }

  function doubleQuoted(word) {
    for (index++; index < source.length && source[index] !== '"';) {
      const char = source[index]
      if (char === '\\') {
        const next = source[index + 1] ?? ''
        word.text += next === '\n' ? '' : /["\\$`]/.test(next) ? next : char + next
        index += 2
      } else if (char === '$') {
        dollar(word)
      } else if (char === '`') {
        backtick()
      } else {
        word.text += char
        index++
      }
    }
    index++
  }

  function readHeredocs() {
    for (const { delimiter, quoted, tabs, command } of heredocs) {
      const lines = []
      while (index < source.length) {
        const end = source.indexOf('\n', index)
        const line = source.slice(index, end === -1 ? source.length : end)
        index = end === -1 ? source.length : end + 1
        if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) {
          break
        }
        lines.push(line)
      }
      const body = lines.join('\n')
      command.input = body
      if (!quoted && /[$`]/.test(body)) {
        const inner = parseShell(`: "${body.replace(/"/g, '')}"`)
        commands.push(...inner.slice(0, -1))
        command.inputNames.push(...(inner.at(-1)?.words.at(-1)?.names ?? []))
      }
    }
    heredocs = []
  }

  function list(end) {
    let command
    let word
    let redirect = null
    const startCommand = () => {
      command = { words: [], reads: [], inputNames: [], input: null, writesFile: false }
      word = newWord()
      redirect = null
    }
    const endWord = () => {
      if (!word.started) {
        return
      }
      if (redirect === '<') {
        command.reads.push(word.text)
      } else if (redirect === '<<<') {
        command.inputNames.push(...word.names)
        command.input = word.text
      } else if (redirect === '>') {
        command.writesFile = !/^\/dev\/(?:stdout|stderr|tty)$|^[12-]$/.test(word.text)
      } else if (redirect?.heredoc) {
        const { tabs } = redirect
        heredocs.push({ delimiter: word.text, quoted: word.quoted === true, tabs, command })
      } else {
        command.words.push(word)
      }
      redirect = null
      word = newWord()
    }
    const endCommand = () => {
      endWord()
      if (command.words.length > 0 || command.reads.length > 0) {
        commands.push(command)
      }
      startCommand()
    }
    startCommand()
    while (index < source.length) {
      const char = source[index]
      if (char === '\\') {
        const next = source[index + 1] ?? ''
        if (next !== '\n') {
          word.text += next
          word.started = true
          word.quoted = true
        }
        index += 2
      } else if (char === "'") {
        const close = source.indexOf("'", index + 1)
        const stop = close === -1 ? source.length : close
        word.text += source.slice(index + 1, stop)
        word.started = true
        word.quoted = true
        index = stop + 1
      } else if (char === '"') {
        word.started = true
        word.quoted = true
        doubleQuoted(word)
      } else if (char === '$' && source[index + 1] === "'") {
        index++
      } else if (char === '$') {
        word.started = true
        dollar(word)
      } else if (char === '`') {
        word.started = true
        backtick()
      } else if (char === '#' && !word.started) {
        const newline = source.indexOf('\n', index)
        index = newline === -1 ? source.length : newline
      } else if (char === '\n') {
        endCommand()
        index++
        readHeredocs()
      } else if (/\s/.test(char)) {
        endWord()
        index++
      } else if (char === '(' && /[<>]/.test(source[index - 1] ?? '') && redirect) {
        redirect = null
        index++
        list(')')
      } else if (char === ')' && end === ')') {
        endCommand()
        index++
        return
      } else if (char === '&' && source[index + 1] === '>') {
        endWord()
        index++
      } else if (/[;|&()]/.test(char)) {
        endCommand()
        index++
      } else if (char === '<' || char === '>') {
        // `2>` names a descriptor, not an argument.
        if (/^\d$/.test(word.text)) {
          word = newWord()
        }
        endWord()
        const operator = /^(?:<<<|<<-?|<>|<&|<|>>|>&|>\||>)/.exec(source.slice(index, index + 3))[0]
        index += operator.length
        redirect = operator.startsWith('>')
          ? '>'
          : operator === '<<' || operator === '<<-'
            ? { heredoc: true, tabs: operator === '<<-' }
            : operator === '<<<'
              ? '<<<'
              : '<'
      } else {
        word.text += char
        word.started = true
        index++
      }
    }
    endCommand()
  }

  list(null)
  return commands
}

const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{', 'coproc'])
const ASSIGNMENT = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'ash'])
const PRINTERS = new Set(['echo', 'printf', 'print'])
const READERS = new Set(
  `cat less more head tail bat batcat tac nl grep egrep fgrep zgrep rg ag ack sed awk gawk mawk cut
   sort uniq diff cmp comm paste join strings xxd od hexdump base64 fold column pr tee jq yq vi vim
   nvim view nano emacs code open type Get-Content gc pbcopy`.split(/\s+/)
)
/** Their first plain argument is a pattern or a script, never a file. */
const PATTERN_FIRST = new Set('grep egrep fgrep zgrep rg ag ack sed awk gawk mawk jq yq'.split(' '))
const INTERPRETERS = /^(?:node|bun|deno|python[\d.]*|ruby|perl|php)$/

/** Commands that run another command, with their options that take a value. */
const WRAPPERS = {
  sudo: /^-[ughpCTUDRr]$/,
  doas: /^-[uC]$/,
  command: null,
  builtin: null,
  exec: /^-a$/,
  nohup: null,
  noglob: null,
  nocorrect: null,
  time: /^-[fo]$/,
  nice: /^-n$/,
  stdbuf: /^-[ioe]$/,
  setsid: null,
  caffeinate: /^-[tw]$/,
  timeout: /^-[sk]$/,
  gtimeout: /^-[sk]$/,
  xargs: /^-[InPLdsEa]$/
}

const nameOf = (word) => baseName(word?.text ?? '').replace(/\.exe$/i, '')
const texts = (words) => words.map(({ text }) => text)

const EVERY_VALUE = 'prints the value of every environment variable'
const NAMES_INSTEAD =
  'To list names only, use `compgen -e`. To check that one is set, use `[ -n "${NAME:+x}" ] && echo set`.'
const RUN_INSTEAD =
  'Let the program that needs the value read it from the environment itself, without printing it.'
const FILE_INSTEAD =
  'To list the names only, use `cut -d= -f1 <file>`. To use the values, start the program that loads the file.'
const CREDENTIAL_INSTEAD =
  'Let the tool it belongs to (git, gh, ssh, aws, docker, psql, npm) use it, without showing it.'

const environment = (what) => `\`${what}\` ${EVERY_VALUE}. ${NAMES_INSTEAD}`
const oneValue = (what) => `${what} prints a secret value. ${NAMES_INSTEAD} ${RUN_INSTEAD}`
/** The refusal when one of `files` holds secrets, or null. */
function shownFile(what, files) {
  if (files.some(isCredentialFile)) {
    return `${what} shows a stored credential. Instead: ${CREDENTIAL_INSTEAD}`
  }
  return files.some(isValuesFile)
    ? `${what} shows the values in an environment file or shell profile. ${FILE_INSTEAD}`
    : null
}

/** Commands whose job is to print a credential, matched from their first argument. */
const CREDENTIAL_COMMANDS = {
  gh: /^auth (?:token\b|status\b.* (?:-[a-z]*t|--show-token)\b)/,
  security:
    /^(?:-\S+ )*(?:find-(?:generic|internet)-password\b.* -[a-z]*[wg]|dump-keychain\b.* -[a-z]*d)/,
  git: /^(?:-[Cc] \S+ |-(?![Cc] )\S+ )*credential(?:-\S+)? (?:fill|get)\b/,
  npm: /\bget\b.*(?:_auth|_password)/i,
  aws: /\bconfigure (?:get\b.*(?:secret|session_token)|export-credentials\b)/i,
  gcloud: /\bauth\b.* print-(?:access|identity)-token\b/
}
CREDENTIAL_COMMANDS.pnpm = CREDENTIAL_COMMANDS.npm
CREDENTIAL_COMMANDS.yarn = CREDENTIAL_COMMANDS.npm

const printsCredential = (name, args) =>
  Object.hasOwn(CREDENTIAL_COMMANDS, name) && CREDENTIAL_COMMANDS[name].test(args.join(' '))
    ? `This \`${name}\` command prints a stored credential. Instead: ${CREDENTIAL_INSTEAD}`
    : null

function checkEnv(words, depth) {
  let empty = false
  for (let at = 1; at < words.length; at++) {
    const { text } = words[at]
    if (text === '--help' || text === '--version') {
      return null
    }
    if (text === '-' || text === '-i' || text === '--ignore-environment') {
      empty = true
    } else if (/^-[uC]$|^--(?:unset|chdir)$/.test(text)) {
      at++
    } else if (/^-S$|^--split-string$/.test(text)) {
      return checkShell(texts(words.slice(at + 1)).join(' '), depth + 1)
    } else if (/^(?:-S|--split-string=)/.test(text)) {
      return checkShell(text.replace(/^(?:-S|--split-string=)/, ''), depth + 1)
    } else if (!text.startsWith('-') && !ASSIGNMENT.test(text)) {
      return checkWords({ words: words.slice(at) }, depth + 1)
    }
  }
  return empty ? null : environment('env')
}

/** `declare`, `typeset`, `export`, `readonly`, `local`: with no names, or with -p, they print. */
function checkDeclaration(name, args) {
  const options = args.filter((text) => /^[-+]/.test(text)).join('')
  const names = args.filter((text) => !/^[-+]/.test(text))
  if (/[fF]/.test(options)) {
    return null
  }
  if (names.length === 0) {
    return environment([name, ...args].join(' '))
  }
  return options.includes('p') && names.some(isSensitive) ? oneValue(`\`${name} -p\``) : null
}

const WHOLE_ENVIRONMENT = [
  /\bprocess\.env\b(?!\s*(?:\??\.|\[))/,
  /\bos\.environ\b(?!\s*(?:\.\s*get\b|\[))/,
  /\bENV\b(?:\.(?:to_a|to_h|each|inspect|map)|\s*(?:$|[;)]))/,
  /%ENV\b/,
  /\bgetenv\(\s*\)/
]

/** Inline scripts, such as `node -p process.env`. Reading names, as in Object.keys, is fine. */
function checkInline(name, args, input) {
  const at = args.findIndex((text) => /^-(?:[a-zA-Z]*[cepr]|-eval|-print)$/.test(text))
  const what = at === -1 ? name : `${name} ${args[at]}`
  const code = (at === -1 ? (input ?? '') : args.slice(at + 1).join(' '))
    .replace(/\bObject\.keys\(\s*process\.env\s*\)|\b(?:sorted|list)\(\s*os\.environ\s*\)/g, '')
    .replace(/\bos\.environ\.keys\(\)|\bENV\.keys\b|\bkeys\s*\(?%ENV\)?/g, '')
  const prints =
    /^-(?:p|-print)$/.test(args[at] ?? '') ||
    /\bprint|console\.|\bputs\b|\bp\s|write|\bsay\b|echo|dump/.test(code)
  if (!prints) {
    return null
  }
  if (WHOLE_ENVIRONMENT.some((pattern) => pattern.test(code))) {
    return environment(what)
  }
  const read =
    /(?:process\.env\??\.|process\.env\[\s*['"]|environ\[\s*['"]|environ\.get\(\s*['"]|getenv\(\s*['"]|ENV\[\s*['"]|\$ENV\{\s*['"]?)(\w+)/g
  if ([...code.matchAll(read)].some((match) => isSensitive(match[1]))) {
    return oneValue(`This \`${what}\` script`)
  }
  const files = [...code.matchAll(/['"]([^'"\n]*)['"]/g)].map((match) => match[1])
  return shownFile(`This \`${what}\` script`, files)
}

/** Editing in place, counting, or listing the names does not show a value. */
function showsNoValue(name, args) {
  return (
    (name === 'sed' && args.some((text) => /^(?:-i|--in-place)/.test(text))) ||
    (/grep$|^rg$/.test(name) &&
      args.some((text) =>
        /^(?:-[a-zA-Z]*[qcl]|--(?:quiet|count|files-with-matches))$/.test(text)
      )) ||
    // A credential file has no `=` to cut at, so its lines would come out whole.
    (name === 'cut' && args.includes('-d=') && args.includes('-f1') && !args.some(isCredentialFile))
  )
}

function filesOf(name, args) {
  if (showsNoValue(name, args)) {
    return []
  }
  const plain = args.filter((text) => !text.startsWith('-'))
  const named = args.some((text) =>
    /^(?:-[a-zA-Z]*[ef]|--(?:regexp|file|expression))(?:=|$)/.test(text)
  )
  return PATTERN_FIRST.has(name) && !named ? plain.slice(1) : plain
}

/** Remote and container commands end with what they run there. */
function runsElsewhere(name, args) {
  const last = baseName(args.at(-1) ?? '')
  return (
    /^(?:env|printenv)$/.test(last) &&
    ((name === 'ssh' && args.length > 1) ||
      (/^(?:docker|podman|kubectl|oc)$/.test(name) && /\b(?:exec|run)\b/.test(args.join(' '))) ||
      (/^(?:npm|pnpm|yarn|bun)$/.test(name) && /^(?:run|exec|x)$/.test(args[0])) ||
      name === 'npx')
  )
}

function checkWords(command, depth) {
  let { words } = command
  while (words.length > 0 && (KEYWORDS.has(words[0].text) || ASSIGNMENT.test(words[0].text))) {
    words = words.slice(1)
  }
  if (words.length === 0) {
    return null
  }
  const name = nameOf(words[0])
  const rest = words.slice(1)
  const args = texts(rest)
  if (Object.hasOwn(WRAPPERS, name)) {
    if (name === 'command' && /^-[vV]+$/.test(args[0] ?? '')) {
      return null
    }
    let at = 0
    while (at < rest.length && args[at].startsWith('-')) {
      at += WRAPPERS[name]?.test(args[at]) ? 2 : 1
    }
    at += name.endsWith('timeout') ? 1 : 0
    return at < rest.length ? checkWords({ ...command, words: rest.slice(at) }, depth + 1) : null
  }
  if (name === 'env') {
    return checkEnv(words, depth)
  }
  if (name === 'printenv') {
    const names = args.filter((text) => !text.startsWith('-'))
    return names.length === 0
      ? environment('printenv')
      : names.some(isSensitive)
        ? oneValue('`printenv`')
        : null
  }
  if (name === 'set') {
    return args.length === 0 ? environment('set') : null
  }
  if (/^(?:export|declare|typeset|readonly|local)$/.test(name)) {
    return checkDeclaration(name, args)
  }
  if (SHELLS.has(name)) {
    const at = args.findIndex((text) => /^-[a-zA-Z]*c$/.test(text))
    const script = at === -1 ? command.input : args[at + 1]
    return script ? checkShell(script, depth + 1) : null
  }
  if (name === 'eval') {
    return checkShell(args.join(' '), depth + 1)
  }
  if (/^(?:powershell|pwsh)$/i.test(name)) {
    return checkPowerShell(args.join(' '))
  }
  if (/^cmd$/i.test(name) && /^\/[ck]$/i.test(args[0] ?? '')) {
    return /^set$/i.test(args.slice(1).join(' ').trim()) ? environment('cmd /c set') : null
  }
  if (PRINTERS.has(name) && rest.some((word) => word.names.some(isSensitive))) {
    return oneValue(`This \`${name}\``)
  }
  if (name === 'ps' && (/^[a-z]*e[a-z]*$/.test(args[0] ?? '') || args.includes('-E'))) {
    return environment(`ps ${args[0]}`)
  }
  const credential = printsCredential(name, args)
  if (credential) {
    return credential
  }
  if (runsElsewhere(name, args)) {
    return environment(args.at(-1))
  }
  if (INTERPRETERS.test(name)) {
    return checkInline(name, args, command.input)
  }
  if (READERS.has(name)) {
    if (name.endsWith('awk') && args.some((text) => /\bENVIRON\b/.test(text))) {
      return environment(`${name} ENVIRON`)
    }
    if (!command.writesFile && command.inputNames?.some(isSensitive)) {
      return oneValue(`This \`${name}\``)
    }
    return shownFile(`This \`${name}\``, filesOf(name, args))
  }
  if (
    name === 'git' &&
    /\b(?:show|diff|blame|cat-file|grep|log)\b/.test(args.slice(0, 4).join(' '))
  ) {
    const shown = args.map((text) => text.split(':').pop() ?? '')
    return shownFile('This `git` command', shown)
  }
  if (/^(?:curl|wget|http|https)$/.test(name)) {
    const sent = args.flatMap((text) => /@(.+)$/.exec(text)?.[1].split(';')[0] ?? [])
    return shownFile(`This \`${name}\``, sent)
  }
  if (name === 'find' && args.some((text) => /^-(?:exec|execdir|ok)$/.test(text))) {
    return args.some((text) => READERS.has(baseName(text)))
      ? shownFile('This `find -exec`', args)
      : null
  }
  return null
}

function checkShell(source, depth = 0) {
  if (depth > MAX_DEPTH) {
    return 'The command is nested too deeply to check. Split it into simpler commands.'
  }
  for (const command of parseShell(source)) {
    const reason = checkWords(command, depth) ?? shownFile('This redirection', command.reads)
    if (reason) {
      return reason
    }
  }
  return null
}

const POWERSHELL_READERS =
  /(?:^|[\s;|({&])(?:get-content|gc|cat|type|select-string|sls|more)\s([^;|)}]*)/gi

function checkPowerShell(command) {
  const source = command.replace(/\((?:get-childitem|gci|dir|ls)\s+env:\)\.(?:name|key)\b/gi, '')
  if (
    /\benv:(?:[\\/]?\*|[\\/]|(?=$|[\s"';|)}]))/i.test(source) ||
    /GetEnvironmentVariables\s*\(/i.test(source) ||
    /\bcmd(?:\.exe)?\s+\/[ck]\s+["']?set\b\s*(?:$|["'|;])/i.test(source)
  ) {
    return `This ${EVERY_VALUE}. To list names only, use \`(Get-ChildItem Env:).Name\`.`
  }
  // A value on its own, or after a printing command, is written out; one being assigned is not.
  const shown =
    /(?:^|[;|({]|\b(?:echo|write-(?:output|host|information|verbose|warning))\b)[^;|=]*?\$\{?env:(\w+)/gi
  if ([...source.matchAll(shown)].some((match) => isSensitive(match[1].toUpperCase()))) {
    return oneValue('This command')
  }
  for (const [, args] of source.matchAll(POWERSHELL_READERS)) {
    const reason = shownFile('This command', args.split(/[\s,"']+/))
    if (reason) {
      return reason
    }
  }
  for (const part of source.split(/[;|&({=\n]+/)) {
    const [name, ...args] = part.trim().split(/\s+/)
    const reason = printsCredential(name.replace(/\.exe$/i, '').toLowerCase(), args)
    if (reason) {
      return reason
    }
  }
  return null
}

/** Why the call is refused, or null when it may run. */
function refusalFor(call) {
  const input = call.tool_input ?? {}
  if (call.tool_name === 'PowerShell') {
    return checkPowerShell(String(input.command ?? ''))
  }
  if (typeof input.command === 'string') {
    return checkShell(input.command)
  }
  if (call.tool_name === 'Read') {
    return shownFile('Read', [String(input.file_path ?? '')])
  }
  if (call.tool_name === 'Grep') {
    return shownFile(
      'Grep',
      [input.path, input.glob].filter((text) => typeof text === 'string')
    )
  }
  return null
}

function refuse(reason) {
  process.stderr.write(`Blocked by Quibo's secret guard. ${reason}\n`)
  process.exitCode = 2
}

try {
  const call = JSON.parse(readFileSync(0, 'utf8'))
  if (typeof call?.tool_name !== 'string') {
    throw new Error('no tool name')
  }
  const reason = refusalFor(call)
  if (reason) {
    refuse(reason)
  }
} catch {
  // Never the error itself: it can quote the input.
  refuse('The guard could not read this call, so it was not allowed.')
}
