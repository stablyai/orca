import { EngineError } from '../contracts'
import {
  createLocalSocketOrcaTransport,
  ORCA_RPC_METHODS,
  type OrcaRpcMethod
} from '../orca-adapter'
import { defaultQuiboUserDataPath } from '../runner/orca/orca-cli'
import { onlyAttachTarget, type AttachCandidate } from './attach-target'
import { text, type Command } from './command'
import { print, printable } from './output'

const DETACH_KEY = '\x1d'
const POLL_MS = 300
const LIST_LIMIT = 1000

type App = <T>(method: OrcaRpcMethod, params: Record<string, unknown>) => Promise<T>
type Screen = { tail: string[]; status: string }

/** The app answers these with a bare code. */
const PROBLEMS: Record<string, string> = {
  terminal_handle_stale: 'No running terminal has that handle. `attach` alone lists them',
  selector_not_found: 'No workspace of the Quibo app matches --worktree',
  selector_ambiguous: 'Several workspaces match --worktree. Use its id: or path:'
}

function connectToApp(env: NodeJS.ProcessEnv = process.env): App {
  const userDataPath = env.ORCA_USER_DATA_PATH || defaultQuiboUserDataPath()
  const transport = createLocalSocketOrcaTransport({ userDataPathForProfile: () => userDataPath })
  return async (method, params) => {
    try {
      return await transport.call({ profileId: 'local', method, params })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.startsWith('Cannot read orcad runtime metadata')) {
        throw new EngineError('offline', `Quibo is not running on this computer. ${message}`)
      }
      throw Object.hasOwn(PROBLEMS, message)
        ? new EngineError('not-found', PROBLEMS[message])
        : error
    }
  }
}

/** A folder workspace is only found by its id; other selectors are the app's to resolve. */
async function workspaceSelector(app: App, selector: string): Promise<string> {
  if (!/^(path|name):/.test(selector)) {
    return selector
  }
  const { worktree } = await app<{ worktree: { id: string } }>(ORCA_RPC_METHODS.worktreeShow, {
    worktree: selector,
    matchFolderWorkspaces: true
  })
  return worktree.id.startsWith('folder:') ? worktree.id : selector
}

async function findTerminal(app: App, worktree: string | undefined): Promise<string> {
  const { terminals, truncated } = await app<{ terminals: AttachCandidate[]; truncated: boolean }>(
    ORCA_RPC_METHODS.terminalList,
    {
      worktree: worktree && (await workspaceSelector(app, worktree)),
      limit: LIST_LIMIT,
      includePreview: false,
      includeVisualLayouts: false
    }
  )
  return onlyAttachTarget(terminals, truncated).handle
}

function renderFrame(banner: string, tail: string[], columns: number, rows: number): string {
  const bar = printable(`${banner}  |  typing goes to the agent  |  Ctrl-] stops watching`)
    .slice(0, columns)
    .padEnd(columns)
  // The wire can hold tabs, and each would move the text of a full-width row.
  const lines = tail
    .slice(-Math.max(rows - 1, 1))
    .map((line) => printable(line).replace(/\t/g, ' '))
  return `\x1b[H\x1b[2J\x1b[7m${bar}\x1b[0m\r\n${lines.join('\r\n')}`
}

/** Shows the terminal and passes on what is typed, until Ctrl-] or its end. Returns why it ended. */
async function watchTerminal(app: App, terminal: string, banner: string): Promise<string> {
  const readScreen = async (): Promise<Screen> =>
    (await app<{ terminal: Screen }>(ORCA_RPC_METHODS.terminalRead, { terminal, screen: true }))
      .terminal
  // An unknown or stale handle fails here, before this terminal changes.
  let screen = await readScreen()

  let done = false
  let reason = ''
  let pending = ''
  let sending: Promise<void> = Promise.resolve()
  let wake = (): void => {}
  const stop = (why = ''): void => {
    done = true
    reason ||= why
    wake()
  }
  const flush = async (): Promise<void> => {
    const typed = pending
    pending = ''
    if (!typed) {
      return
    }
    const { send } = await app<{ send: { accepted: boolean } }>(ORCA_RPC_METHODS.terminalSend, {
      terminal,
      text: typed
    })
    if (!send.accepted) {
      stop('The terminal did not accept what was typed.')
    }
  }
  const onInput = (chunk: string): void => {
    const detach = chunk.indexOf(DETACH_KEY)
    pending += detach === -1 ? chunk : chunk.slice(0, detach)
    // Chained so keystrokes arrive in order.
    sending = sending
      .then(flush)
      .catch((error: unknown) => stop(error instanceof Error ? error.message : String(error)))
    if (detach !== -1) {
      stop()
    }
  }

  const { stdin, stdout } = process
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.on('data', onInput)
  // Alternate screen, no autowrap, bracketed paste.
  stdout.write('\x1b[?1049h\x1b[?7l\x1b[?2004h')
  try {
    let last = ''
    while (!done) {
      const frame = renderFrame(banner, screen.tail, stdout.columns, stdout.rows)
      if (frame !== last) {
        stdout.write(frame)
        last = frame
      }
      if (screen.status === 'exited') {
        stop('The agent terminal has exited.')
        break
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, POLL_MS)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      if (!done) {
        screen = await readScreen()
      }
    }
    await sending
  } finally {
    stdin.off('data', onInput)
    stdin.setRawMode(false)
    stdin.pause()
    stdout.write('\x1b[?2004l\x1b[?7h\x1b[?1049l')
  }
  return reason
}

export const attachCommands: Command[] = [
  {
    usage: 'attach',
    options: {
      terminal: { type: 'string' },
      worktree: { type: 'string' },
      banner: { type: 'string' }
    },
    async run(_args, flags) {
      const [terminal, worktree] = [text(flags, 'terminal'), text(flags, 'worktree')]
      if (terminal !== undefined && worktree !== undefined) {
        throw new EngineError('invalid', 'Use --terminal or --worktree, not both')
      }
      // An empty value is a failed lookup in a script, not "any".
      if (terminal === '' || worktree === '') {
        throw new EngineError('invalid', '--terminal and --worktree need a value')
      }
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new EngineError('invalid', 'attach needs an interactive terminal')
      }
      const app = connectToApp()
      const target = terminal ?? (await findTerminal(app, worktree))
      const reason = await watchTerminal(app, target, text(flags, 'banner') ?? target)
      if (reason) {
        print(reason)
        return 1
      }
    }
  }
]
