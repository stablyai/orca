import { realpath, stat } from 'node:fs/promises'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitExecFileSync } from '../../command-runner/git-exec-file-sync'
import { scanGitMarkerAsync, type GitMarkerScanResult } from './repo-git-marker-scan'

export function execGitRepoCommandSync(args: string[], cwd: string): string {
  return gitExecFileSync(args, { cwd, hostGit: true })
}

type GitRepoCommand =
  | { kind: 'git'; args: string[]; cwd: string }
  | { kind: 'isDirectory'; path: string }
  | { kind: 'scanGitMarker'; path: string }
  | { kind: 'resolveRealPath'; path: string }

type GitRepoCommandResult = string | boolean | GitMarkerScanResult | null

export type GitRepoCommands<T> = Generator<GitRepoCommand, T, GitRepoCommandResult>

export function* gitRepoOutput(args: string[], options: { cwd: string }): GitRepoCommands<string> {
  const result = yield { kind: 'git', args, cwd: options.cwd }
  return typeof result === 'string' ? result : ''
}

export function* gitRepoIsDirectory(path: string): GitRepoCommands<boolean> {
  const result = yield { kind: 'isDirectory', path }
  return result === true
}

export function* gitRepoScanMarker(path: string): GitRepoCommands<GitMarkerScanResult> {
  const result = yield { kind: 'scanGitMarker', path }
  return result && typeof result === 'object' && 'status' in result ? result : { status: 'absent' }
}

export function* gitRepoResolveRealPath(path: string): GitRepoCommands<string | null> {
  const result = yield { kind: 'resolveRealPath', path }
  return typeof result === 'string' ? result : null
}

async function resolveRealPathAsync(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

// One decision tree keeps Git failures and marker fallbacks identical across both callers.
export async function runGitRepoCommands<T>(commands: GitRepoCommands<T>): Promise<T> {
  let step = commands.next()
  while (!step.done) {
    const command = step.value
    try {
      if (command.kind === 'git') {
        const { stdout } = await gitExecFileAsync(command.args, {
          cwd: command.cwd,
          // Host Git on purpose: read-only detection of whether and where a folder is a repo.
          hostGit: true,
          timeout: 15_000
        })
        step = commands.next(stdout)
      } else if (command.kind === 'isDirectory') {
        const isDir = await stat(command.path)
          .then((s) => s.isDirectory())
          .catch(() => false)
        step = commands.next(isDir)
      } else if (command.kind === 'scanGitMarker') {
        step = commands.next(await scanGitMarkerAsync(command.path))
      } else {
        step = commands.next(await resolveRealPathAsync(command.path))
      }
    } catch (error) {
      step = commands.throw(error)
    }
  }
  return step.value
}
