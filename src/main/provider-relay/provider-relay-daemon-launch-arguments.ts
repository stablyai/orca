import { basename } from 'node:path'

export type DaemonLaunchArguments = { socketPath: string; tokenPath: string; launchNonce: string }

const ENTRY = 'daemon-entry.js'
/** The flags the launcher writes right after the entry script, in its order. */
const FLAGS = ['--socket', '--token', '--pid-record', '--launch-nonce', '--entry-path'] as const

/**
 * The socket, token and launch nonce a daemon process was launched with, read from its command
 * line, or null unless they can be read exactly. Only the launcher's own form counts: the entry
 * script, then `--socket`, `--token`, `--pid-record`, `--launch-nonce`, `--entry-path` in that
 * order, each given once, so the value the daemon acts on is the one read here.
 * - With the arguments apart (procfs separates them by NUL), each value is its own argument.
 * - Flattened into one line (macOS `ps` joins them with spaces, and paths hold spaces), each value
 *   is the text between its flag and the next one; a flag found twice, missing or out of order
 *   makes the line ambiguous.
 */
export function daemonLaunchArguments(commandLine: string): DaemonLaunchArguments | null {
  const values = commandLine.includes('\0')
    ? separateValues(commandLine)
    : flattenedValues(commandLine)
  if (!values) {
    return null
  }
  const [socketPath, tokenPath, , launchNonce] = values
  return socketPath && tokenPath && launchNonce ? { socketPath, tokenPath, launchNonce } : null
}

/** The value after each flag, in flag order; null when a flag isn't given exactly once, in order. */
function separateValues(commandLine: string): string[] | null {
  const args = commandLine.split('\0')
  const at = FLAGS.map((flag) => args.indexOf(flag))
  if (
    at.some((index, flag) => index < 1 || args.lastIndexOf(FLAGS[flag]) !== index) ||
    at.some((index, flag) => flag > 0 && index !== at[flag - 1] + 2) ||
    basename(args[at[0] - 1]) !== ENTRY
  ) {
    return null
  }
  return at.map((index) => args[index + 1] ?? '')
}

function flattenedValues(commandLine: string): string[] | null {
  const marks = FLAGS.map((flag) => ` ${flag} `)
  const at = marks.map((mark) => commandLine.indexOf(mark))
  if (
    at.some((index, flag) => index < 0 || commandLine.lastIndexOf(marks[flag]) !== index) ||
    at.some((index, flag) => flag > 0 && index <= at[flag - 1]) ||
    !commandLine.slice(0, at[0]).endsWith(`/${ENTRY}`)
  ) {
    return null
  }
  // The last flag's value runs to the next flag the launcher writes; it is not one of the three.
  return at.map((index, flag) =>
    commandLine.slice(index + marks[flag].length, at[flag + 1] ?? commandLine.length)
  )
}
