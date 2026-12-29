import { windowsDriveSeparatorKey } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import type { NormalizedWorkspacePortProbe } from './local-workspace-port-scan-state'

const pathListFlags = new Set(['-cp', '-classpath', '--classpath', '--class-path', '--module-path'])
const inlineCodeFlags = new Set(['-e', '--eval'])
const dashCInlineCodeExecutables = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ash',
  'ksh',
  'fish',
  'ruby',
  'perl'
])

function executableBasename(arg0: string | undefined): string {
  if (!arg0) {
    return ''
  }
  const slash = arg0.lastIndexOf('/')
  return (slash !== -1 ? arg0.slice(slash + 1) : arg0).toLowerCase()
}

function isDashCInlineCodeExecutable(arg0: string | undefined): boolean {
  const name = executableBasename(arg0)
  return dashCInlineCodeExecutables.has(name) || /^python(?:\d+(?:\.\d+)*)?$/.test(name)
}

function isJavaExecutable(arg0: string | undefined): boolean {
  const name = executableBasename(arg0)
  return name === 'java' || name === 'javaw'
}

type IndexedProbe = { probe: NormalizedWorkspacePortProbe; order: number }
type PathNode = {
  singleSymbol?: number
  singleChild?: PathNode
  children?: Map<number, PathNode>
  value?: IndexedProbe
  failure?: PathNode
  best?: IndexedProbe
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13)
}

function isSeparator(code: number, windows: boolean): boolean {
  return code === 47 || (windows && code === 92)
}

function isEscapedByBackslash(text: string, index: number): boolean {
  let start = index
  while (text.charCodeAt(start - 1) === 92) {
    start--
  }
  return (index - start) % 2 === 1
}

function isPathStartBoundary(text: string, index: number): boolean {
  if (index === 0) {
    return true
  }
  const code = text.charCodeAt(index - 1)
  if (code < 128) {
    return isAsciiWhitespace(code) || code === 34 || code === 39 || code === 61
  }
  return /\s/.test(text[index - 1])
}

function isCommandEndBoundary(
  text: string,
  index: number,
  inDoubleQuotes: boolean,
  inNestedSingleQuotes: boolean
): boolean {
  if (index >= text.length) {
    return true
  }
  const code = text.charCodeAt(index)
  // None of these can be inside a Windows file name.
  if (code === 34 || code === 58 || isSeparator(code, process.platform === 'win32')) {
    return true
  }
  if (inDoubleQuotes) {
    return inNestedSingleQuotes && code === 39
  }
  if (code < 128) {
    return isAsciiWhitespace(code) || code === 39
  }
  return /\s/.test(text[index])
}

// Encode valid starts so suffix winners never need a separate boundary-filter walk.
function pathSymbolAt(text: string, index: number, code = text.charCodeAt(index)): number {
  return code + (isPathStartBoundary(text, index) ? 0x10000 : 0)
}

function getChild(node: PathNode, symbol: number): PathNode | undefined {
  if (node.children) {
    return node.children.get(symbol)
  }
  return node.singleSymbol === symbol ? node.singleChild : undefined
}

function getOrCreateChild(node: PathNode, symbol: number): PathNode {
  if (node.children) {
    let child = node.children.get(symbol)
    if (!child) {
      child = {}
      node.children.set(symbol, child)
    }
    return child
  }
  if (node.singleChild === undefined) {
    const child: PathNode = {}
    node.singleSymbol = symbol
    node.singleChild = child
    return child
  }
  if (node.singleSymbol === symbol) {
    return node.singleChild
  }
  const children = new Map<number, PathNode>()
  children.set(node.singleSymbol!, node.singleChild)
  const child: PathNode = {}
  children.set(symbol, child)
  node.children = children
  node.singleSymbol = undefined
  node.singleChild = undefined
  return child
}

function preferredProbe(
  current: IndexedProbe | undefined,
  candidate: IndexedProbe | undefined
): IndexedProbe | undefined {
  if (
    candidate &&
    (!current ||
      candidate.probe.normalizedPath.length > current.probe.normalizedPath.length ||
      (candidate.probe.normalizedPath.length === current.probe.normalizedPath.length &&
        candidate.order < current.order))
  ) {
    return candidate
  }
  return current
}

export class WorkspacePortPathIndex {
  private readonly root: PathNode = {}
  private byWorktreeId: Map<string, NormalizedWorkspacePortProbe> | undefined
  private commandPrepared = false

  constructor(private readonly probes: readonly NormalizedWorkspacePortProbe[]) {
    for (let order = 0; order < probes.length; order++) {
      const probe = probes[order]
      let node = this.root
      for (let i = 0; i < probe.normalizedPath.length; i++) {
        node = getOrCreateChild(node, pathSymbolAt(probe.normalizedPath, i))
      }
      node.value ??= { probe, order }
    }
  }

  findWorktreeId(worktreeId: string): NormalizedWorkspacePortProbe | undefined {
    this.byWorktreeId ??= new Map(
      this.probes.map((probe) => [windowsDriveSeparatorKey(probe.worktree.id), probe])
    )
    return this.byWorktreeId.get(windowsDriveSeparatorKey(worktreeId))
  }

  findCwd(cwd: string): NormalizedWorkspacePortProbe | undefined {
    let node = this.root
    let best: IndexedProbe | undefined
    for (let i = 0; i < cwd.length; i++) {
      const child = getChild(node, pathSymbolAt(cwd, i))
      if (!child) {
        break
      }
      node = child
      // Why: a filesystem-root workspace path already ends in a separator.
      if (
        node.value &&
        (i + 1 === cwd.length || cwd.charCodeAt(i + 1) === 47 || cwd.charCodeAt(i) === 47)
      ) {
        best = node.value
      }
    }
    return best?.probe
  }

  private findLinuxArgv(command: string): NormalizedWorkspacePortProbe | undefined {
    const slash = getChild(this.root, pathSymbolAt('/', 0))
    let best: IndexedProbe | undefined
    const matchPath = (path: string): void => {
      let node = path.startsWith('/') ? slash : undefined
      let i = 0
      while (node) {
        while (path[i] === '/' && path[i + 1] === '/') {
          i++
        }
        i++
        if (node.value && (i === path.length || path[i] === '/')) {
          best = preferredProbe(best, node.value)
        }
        node = i < path.length ? getChild(node, pathSymbolAt(path, i)) : undefined
      }
    }

    const args = command.split('\0')
    const allowDashCInlineCode = isDashCInlineCodeExecutable(args[0])
    const allowDashPModulePath = isJavaExecutable(args[0])
    const isInlineCodeFlag = (flag: string | undefined): boolean =>
      flag !== undefined && (inlineCodeFlags.has(flag) || (allowDashCInlineCode && flag === '-c'))
    const isPathListFlag = (flag: string | undefined): boolean =>
      flag !== undefined && (pathListFlags.has(flag) || (allowDashPModulePath && flag === '-p'))
    for (const [i, arg] of args.entries()) {
      if (!arg.includes('/')) {
        continue
      }
      const previous = args[i - 1]
      const assignment = isInlineCodeFlag(previous) ? null : arg.match(/^(-[^=]*|[A-Za-z_]\w*)=/)
      const value = assignment ? arg.slice(assignment[0].length) : arg
      const flag = assignment?.[1] ?? previous
      if (isPathListFlag(flag) || /^(?:CLASSPATH|PYTHONPATH|NODE_PATH)=/.test(arg)) {
        for (const path of value.split(':')) {
          matchPath(path)
        }
      } else if (isInlineCodeFlag(flag) || (/[(;\n]/.test(value) && !value.startsWith('/'))) {
        // Only a quote immediately before a slash opens a path, so stray apostrophes can't hide it.
        const paths = /'(\/[^']*)'|"(\/[^"]*)"|(?:^|[\s(=,;])(\/[^\s"'(),;]*)/g
        for (const match of value.matchAll(paths)) {
          matchPath(match[1] ?? match[2] ?? match[3])
        }
      } else {
        matchPath(value)
      }
    }
    return best?.probe
  }

  findCommand(commandLine: string): NormalizedWorkspacePortProbe | undefined {
    if (
      commandLine.length === 0 ||
      (this.root.singleChild === undefined && !this.root.children?.size)
    ) {
      return undefined
    }
    if (process.platform === 'linux' && commandLine.includes('\0')) {
      return this.findLinuxArgv(commandLine)
    }
    this.prepareCommandMatches()
    const windows = process.platform === 'win32'
    const command = windows ? commandLine.toLowerCase() : commandLine
    let inDoubleQuotes = false
    // Inline code (`-c "chdir('C:\\app')"`) quotes a path again inside the argument.
    let inNestedSingleQuotes = false
    let node = this.root
    let best: IndexedProbe | undefined
    for (let i = 0; i < command.length; i++) {
      const code = command.charCodeAt(i)
      if (windows && code === 34 && !isEscapedByBackslash(command, i)) {
        inDoubleQuotes = !inDoubleQuotes
        inNestedSingleQuotes = false
      } else if (inDoubleQuotes && code === 39) {
        inNestedSingleQuotes = !inNestedSingleQuotes
      }
      const separator = isSeparator(code, windows)
      const symbol = pathSymbolAt(command, i, separator ? 47 : code)
      // A run of separators counts as one, like in the indexed paths.
      while (separator && isSeparator(command.charCodeAt(i + 1), windows)) {
        i++
      }
      let next = getChild(node, symbol)
      while (!next && node !== this.root) {
        node = node.failure ?? this.root
        next = getChild(node, symbol)
      }
      node = next ?? this.root
      if (node.best && isCommandEndBoundary(command, i + 1, inDoubleQuotes, inNestedSingleQuotes)) {
        best = preferredProbe(best, node.best)
      }
    }
    return best?.probe
  }

  private prepareCommandMatches(): void {
    if (this.commandPrepared) {
      return
    }
    const queue: PathNode[] = []
    if (this.root.singleChild !== undefined) {
      this.root.singleChild.failure = this.root
      this.root.singleChild.best = this.root.singleChild.value
      queue.push(this.root.singleChild)
    } else if (this.root.children) {
      for (const child of this.root.children.values()) {
        child.failure = this.root
        child.best = child.value
        queue.push(child)
      }
    }
    const linkChild = (node: PathNode, symbol: number, child: PathNode): void => {
      let fallback = node.failure ?? this.root
      let suffix = getChild(fallback, symbol)
      while (!suffix && fallback !== this.root) {
        fallback = fallback.failure ?? this.root
        suffix = getChild(fallback, symbol)
      }
      child.failure = suffix ?? this.root
      child.best = preferredProbe(child.value, child.failure.best)
      queue.push(child)
    }
    for (let i = 0; i < queue.length; i++) {
      const node = queue[i]
      if (node.singleChild !== undefined) {
        linkChild(node, node.singleSymbol!, node.singleChild)
      } else if (node.children) {
        for (const [symbol, child] of node.children) {
          linkChild(node, symbol, child)
        }
      }
    }
    this.commandPrepared = true
  }
}
