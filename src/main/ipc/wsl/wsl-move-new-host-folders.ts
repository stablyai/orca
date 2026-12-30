/** Which folders a distro still has, or has no more, read through its running host. */
import { Readable } from 'node:stream'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { outsideWslUserAct } from '../../wsl/discovery/wsl-user-act-scope'
import { holdBackgroundStopFence } from '../../wsl/orcad/wsl-orcad-background-stop-fences'
import {
  fenceTransportOnStop,
  openWslConnectStopFence
} from '../../wsl/orcad/connection/wsl-orcad-connect-stop-fence'
import {
  createWslOrcadHostTransport,
  type WslOrcadHostTransport,
  type WslOrcadHostTransportOptions
} from '../../wsl/orcad/wsl-orcad-host-transport'

type CreateTransport = (options: WslOrcadHostTransportOptions) => WslOrcadHostTransport

const CHECK_TIMEOUT_MS = 15_000

// Paths go on stdin, one per line, so no count of them can outgrow the Windows command line.
// `0` only when the system says there is no such path; `?` when it can't tell, as without access.
export const WSL_FOLDERS_SCRIPT = `while IFS= read -r p; do
  if [ -e "$p" ]; then echo 1; continue; fi
  case $(LC_ALL=C ls -d -- "$p" 2>&1) in
    *': No such file or directory') echo 0 ;;
    *) echo '?' ;;
  esac
done`

// One line per path: `=` and its real path, or nothing. `end` proves the answer whole.
const WSL_REAL_FOLDERS_SCRIPT = `while IFS= read -r p; do
  if [ -e "$p" ] && r=$(readlink -f -- "$p" 2>/dev/null && echo .); then
    printf '=%s\\n' "\${r%??}"
  else echo; fi
done
echo end`

/** Throws unless each path has its one line: a line break in a real path proves nothing. */
function parseWslRealFolders(
  paths: readonly string[],
  output: string
): ReadonlyMap<string, string> {
  const lines = output.split('\n')
  if (
    lines.length !== paths.length + 2 ||
    lines[paths.length] !== 'end' ||
    lines.slice(0, paths.length).some((line) => line !== '' && !line.startsWith('=/'))
  ) {
    throw new Error('wsl_folders_answer_incomplete')
  }
  return new Map(
    paths.flatMap((path, index) => (lines[index] ? [[path, lines[index].slice(1)] as const] : []))
  )
}

/** The paths with this answer. Throws unless every path has an answer: cut-off output proves nothing. */
export function parseWslFolders(
  paths: readonly string[],
  output: string,
  wanted: '0' | '1'
): ReadonlySet<string> {
  const answers = output.split('\n').map((line) => line.trim())
  if (paths.some((_path, index) => !['0', '1', '?'].includes(answers[index]))) {
    throw new Error('wsl_folders_answer_incomplete')
  }
  return new Set(paths.filter((_path, index) => answers[index] === wanted))
}

/** The folders the user can use; one that can't be read counts as not there. */
export const readWslFoldersPresent = (
  environmentId: string,
  distro: string,
  paths: readonly string[]
): Promise<ReadonlySet<string>> => readWslFolders(environmentId, distro, paths, '1')

/** Only the folders that surely don't exist. */
export const readWslFoldersAbsent = (
  environmentId: string,
  distro: string,
  paths: readonly string[],
  createTransport?: CreateTransport
): Promise<ReadonlySet<string>> =>
  readWslFolders(environmentId, distro, paths, '0', createTransport)

/** Where each folder the user can use really is, links followed; one that isn't there has no entry. */
export async function readWslRealFolders(
  environmentId: string,
  distro: string,
  paths: readonly string[]
): Promise<ReadonlyMap<string, string>> {
  const asked = askable(paths)
  return asked.length === 0
    ? new Map()
    : parseWslRealFolders(
        asked,
        await askWslFolders(environmentId, distro, asked, WSL_REAL_FOLDERS_SCRIPT)
      )
}

// A path with a line break can't be asked about one per line; it is in no answer.
const askable = (paths: readonly string[]) => paths.filter((path) => !/[\r\n]/.test(path))

async function readWslFolders(
  environmentId: string,
  distro: string,
  paths: readonly string[],
  wanted: '0' | '1',
  createTransport?: CreateTransport
): Promise<ReadonlySet<string>> {
  const asked = askable(paths)
  return asked.length === 0
    ? new Set()
    : parseWslFolders(
        asked,
        await askWslFolders(environmentId, distro, asked, WSL_FOLDERS_SCRIPT, createTransport),
        wanted
      )
}

/** Reads only. Throws unless the distro is proven running right before its wsl.exe starts. */
async function askWslFolders(
  environmentId: string,
  distro: string,
  asked: readonly string[],
  script: string,
  createTransport: CreateTransport = createWslOrcadHostTransport
): Promise<string> {
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS)
  // As the host's pinned account (or the default user), so "there" means the user can use it.
  const transport = createTransport({
    target: { kind: 'wsl', id: environmentId, distro, label: distro },
    commandLoops: false,
    signal
  })
  const fence = openWslConnectStopFence(distro)
  holdBackgroundStopFence(distro, fence)
  try {
    // A user's Retry may start the distro, but not again after they stopped it meanwhile.
    return await outsideWslUserAct(() =>
      execCommand(fenceTransportOnStop(transport, fence), script, {
        signal,
        stdin: Readable.from([Buffer.from(`${asked.join('\n')}\n`)])
      })
    )
  } finally {
    transport.dispose()
    fence.dispose()
  }
}
