import {
  classifyGitCommand,
  findGitSubcommandIndex
} from '../../../../shared/git/commands/git-command-classification'
import { DEFAULT_GIT_MAX_BUFFER } from '../git-exec-options'
import { execFileCapture, type ExecFileCaptureOptions } from './exec-file-capture'
import type { HostedCommandClient } from './hosted-command-client'

let client: HostedCommandClient | undefined

export function setHostedGitReadClient(next: HostedCommandClient): void {
  client?.close()
  client = next
}

export function closeHostedGitReads(): void {
  client?.close()
}

export function captureGitCommand(
  command: string,
  args: string[],
  options: ExecFileCaptureOptions
) {
  return tryHostedRead(command, args, options) ?? execFileCapture(command, args, options)
}

function tryHostedRead(command: string, args: string[], options: ExecFileCaptureOptions) {
  if (
    !client ||
    command !== 'git' ||
    !options.ownedPosixGroup ||
    options.terminationBarrier ||
    options.canStart ||
    options.onStderr ||
    options.spawnOnWorkerThread === false ||
    options.workerLossEndsLifetime !== true ||
    typeof options.cwd !== 'string' ||
    !options.timeout ||
    options.timeout <= 0 ||
    options.timeout > 2_147_000_000 ||
    args.some((arg) => arg === '--output' || arg.startsWith('--output='))
  ) {
    return undefined
  }
  const subcommand = args[findGitSubcommandIndex(args)]
  // Branch and config accept mutually overriding flags. Status may write the index.
  if (
    subcommand === 'branch' ||
    subcommand === 'config' ||
    (subcommand === 'status' &&
      (options.env?.GIT_OPTIONAL_LOCKS !== '0' || args.includes('--optional-locks'))) ||
    classifyGitCommand(args) !== 'read'
  ) {
    return undefined
  }
  const maxBuffer = options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER
  const encoding = options.encoding ?? 'utf8'
  if (
    !Number.isSafeInteger(maxBuffer) ||
    maxBuffer < 0 ||
    (encoding !== 'buffer' && !Buffer.isEncoding(encoding))
  ) {
    return undefined
  }
  return client.run(
    {
      command,
      args,
      cwd: options.cwd,
      env: options.env ?? process.env,
      encoding,
      maxBuffer,
      timeout: options.timeout,
      stdin: options.stdin
    },
    options
  )
}
