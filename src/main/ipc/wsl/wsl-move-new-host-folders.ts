/** Which moved projects' folders a replaced distro still has, read through its running host. */
import { Readable } from 'node:stream'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { createWslOrcadHostTransport } from '../../wsl/orcad/wsl-orcad-host-transport'

const CHECK_TIMEOUT_MS = 15_000

// Paths go on stdin, one per line, so no count of them can outgrow the Windows command line.
export const WSL_FOLDERS_PRESENT_SCRIPT =
  'while IFS= read -r p; do if [ -e "$p" ]; then echo 1; else echo 0; fi; done'

/** The paths whose answer line is `1`. Throws unless every path has an answer: cut-off output proves nothing. */
export function parseWslFoldersPresent(
  paths: readonly string[],
  output: string
): ReadonlySet<string> {
  const answers = output.split('\n').map((line) => line.trim())
  if (paths.some((_path, index) => answers[index] !== '1' && answers[index] !== '0')) {
    throw new Error('wsl_folders_answer_incomplete')
  }
  return new Set(paths.filter((_path, index) => answers[index] === '1'))
}

/** Reads only. Called right after a no-boot connect, so the distro is already running. */
export async function readWslFoldersPresent(
  environmentId: string,
  distro: string,
  paths: readonly string[]
): Promise<ReadonlySet<string>> {
  // A path with a line break can't be asked about one per line; it counts as not there.
  const asked = paths.filter((path) => !/[\r\n]/.test(path))
  if (asked.length === 0) {
    return new Set()
  }
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS)
  // As the host's pinned account (or the default user), so "there" means the user can use it.
  const transport = createWslOrcadHostTransport({
    target: { kind: 'wsl', id: environmentId, distro, label: distro },
    commandLoops: false,
    signal
  })
  try {
    const output = await execCommand(transport, WSL_FOLDERS_PRESENT_SCRIPT, {
      signal,
      stdin: Readable.from([Buffer.from(`${asked.join('\n')}\n`)])
    })
    return parseWslFoldersPresent(asked, output)
  } finally {
    transport.dispose()
  }
}
