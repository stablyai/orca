import { extractTarOperands } from './tar-extract-operands'

const SEARCH_COMMANDS = new Set(['rg', 'ag', 'ack', 'grep', 'egrep', 'fgrep'])
const COPY_MOVE_COMMANDS = new Set(['cp', 'mv', 'rsync', 'scp'])
const REMOTE_SPEC_COMMANDS = new Set(['rsync', 'scp'])

const COMMON_SEARCH_VALS =
  '-e --regexp -f --file -m --max-count -A --after-context -B --before-context -C --context --color --colour'
const GREP_VALUE_OPTS = new Set(
  `${COMMON_SEARCH_VALS} -d --directories -D --devices --include --exclude --exclude-dir --exclude-from --label`.split(
    ' '
  )
)
const RG_VALUE_OPTS = new Set(
  `${COMMON_SEARCH_VALS} -g --glob --iglob -t --type -T --type-not -j --threads --max-depth -M --max-columns -E --encoding --colors --engine --pre --pre-glob -r --replace`.split(
    ' '
  )
)
const AG_ACK_VALUE_OPTS = new Set(
  `${COMMON_SEARCH_VALS} -G --file-search-regex --ignore --ignore-dir -t --type --depth`.split(' ')
)
const SEARCH_VALUE_OPTS: Readonly<Record<string, ReadonlySet<string>>> = {
  grep: GREP_VALUE_OPTS,
  egrep: GREP_VALUE_OPTS,
  fgrep: GREP_VALUE_OPTS,
  rg: RG_VALUE_OPTS,
  ag: AG_ACK_VALUE_OPTS,
  ack: AG_ACK_VALUE_OPTS
}

const COPY_VALUE_OPTS: Readonly<Record<string, ReadonlySet<string>>> = {
  cp: new Set(['-t', '--target-directory', '-S', '--suffix', '--no-preserve']),
  mv: new Set(['-t', '--target-directory', '-S', '--suffix']),
  rsync: new Set(
    '-e --rsh -f --filter --exclude --include --exclude-from --include-from --files-from --bwlimit --chmod --chown --compare-dest --copy-dest --link-dest --log-file --max-size --min-size --partial-dir --temp-dir --backup-dir --suffix --timeout --out-format'.split(
      ' '
    )
  ),
  scp: new Set(['-c', '-F', '-i', '-J', '-l', '-o', '-P', '-S']),
  zip: new Set(['-x', '-i', '-b', '-n', '-t', '-tt', '-P', '-s'])
}

export type RecursiveDirOperand = { target: string; allowMissing: boolean; denyReason?: string }

const isRemoteSpec = (s: string): boolean => /^[^/\\]+:/.test(s) && !/^[A-Za-z]:[\\/]/.test(s)

export function extractRecursiveDirOperands(
  cmdBase: string,
  tokens: readonly string[],
  cmdIdx: number,
  cwd?: string
): RecursiveDirOperand[] {
  if (cmdBase === 'tar') {
    return extractTarOperands(tokens, cmdIdx, cwd)
  }
  if (cmdBase === 'find') {
    const dirs: RecursiveDirOperand[] = []
    for (let i = cmdIdx + 1; i < tokens.length; i += 1) {
      const tok = tokens[i]!
      if (/^(?:[0-9]*>>?|<|&>>?)$/.test(tok)) {
        i += 1
        continue
      }
      if (/^(?:[0-9]*>>?|<|&>>?)/.test(tok)) {
        continue
      }
      if (
        dirs.length === 0 &&
        (tok === '-H' || tok === '-L' || tok === '-P' || tok.startsWith('-O'))
      ) {
        continue
      }
      if (dirs.length === 0 && tok === '-D') {
        i += 1
        continue
      }
      if (tok.startsWith('-') || tok === '!' || tok === '(' || tok === ')') {
        break
      }
      dirs.push({ target: tok, allowMissing: false })
    }
    return dirs.length > 0 ? dirs : [{ target: '.', allowMissing: false }]
  }

  const positionals: string[] = []
  let afterDoubleDash = false
  let hasExplicitPattern = false
  let hasReference = false
  let targetDir: string | undefined

  for (let i = cmdIdx + 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    if (/^(?:[0-9]*>>?|<|&>>?)$/.test(tok)) {
      i += 1
      continue
    }
    if (/^(?:[0-9]*>>?|<|&>>?)/.test(tok)) {
      continue
    }
    if (!afterDoubleDash && tok === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && tok.startsWith('-') && tok !== '-') {
      if (tok.startsWith('--target-directory=')) {
        targetDir = tok.slice('--target-directory='.length)
        continue
      }
      if (tok.startsWith('--reference=')) {
        hasReference = true
        continue
      }
      if (
        SEARCH_COMMANDS.has(cmdBase) &&
        (tok === '-e' ||
          tok === '--regexp' ||
          tok === '-f' ||
          tok === '--file' ||
          tok.startsWith('--regexp=') ||
          tok.startsWith('--file=') ||
          /^-[ef].+/.test(tok))
      ) {
        hasExplicitPattern = true
      }
      if (!tok.includes('=')) {
        if (
          (cmdBase === 'cp' || cmdBase === 'mv') &&
          (tok === '-t' || tok === '--target-directory')
        ) {
          targetDir = tokens[++i]
          continue
        }
        if (SEARCH_VALUE_OPTS[cmdBase]?.has(tok)) {
          i += 1
          continue
        }
        if (COPY_VALUE_OPTS[cmdBase]?.has(tok)) {
          i += 1
          continue
        }
      }
      continue
    }
    positionals.push(tok)
  }

  if (SEARCH_COMMANDS.has(cmdBase)) {
    const paths = hasExplicitPattern ? positionals : positionals.slice(1)
    return paths.length > 0
      ? paths.map((target) => ({ target, allowMissing: false }))
      : [{ target: '.', allowMissing: false }]
  }
  if (COPY_MOVE_COMMANDS.has(cmdBase)) {
    const skipRemote = (p: string): boolean => REMOTE_SPEC_COMMANDS.has(cmdBase) && isRemoteSpec(p)
    const out: RecursiveDirOperand[] = []
    if (targetDir) {
      for (const p of positionals) {
        if (!skipRemote(p)) {
          out.push({ target: p, allowMissing: false })
        }
      }
      if (!skipRemote(targetDir)) {
        out.push({ target: targetDir, allowMissing: true })
      }
      return out
    }
    if (positionals.length >= 2) {
      for (let i = 0; i < positionals.length - 1; i += 1) {
        if (!skipRemote(positionals[i]!)) {
          out.push({ target: positionals[i]!, allowMissing: false })
        }
      }
      const dest = positionals.at(-1)!
      if (!skipRemote(dest)) {
        out.push({ target: dest, allowMissing: true })
      }
      return out
    }
    return positionals
      .filter((p) => !skipRemote(p))
      .map((target) => ({ target, allowMissing: false }))
  }
  if (cmdBase === 'zip') {
    return positionals.map((target, idx) => ({ target, allowMissing: idx === 0 }))
  }
  if (cmdBase === 'chmod' || cmdBase === 'chown') {
    const paths = hasReference ? positionals : positionals.slice(1)
    return paths.map((target) => ({ target, allowMissing: false }))
  }
  return positionals.map((target) => ({ target, allowMissing: false }))
}
