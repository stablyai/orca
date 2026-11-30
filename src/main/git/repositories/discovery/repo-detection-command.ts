import { statSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { resolveRealPathSync } from '../../../../shared/file-access/real-path-sync'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitExecFileSync } from '../../command-runner/git-exec-file-sync'
import {
  scanGitMarkerAsync,
  scanGitMarkerSync,
  type GitMarkerScanResult
} from './repo-git-marker-scan'

type GitRepoCommand =
  | { kind: 'git'; args: string[]; cwd: string }
  | { kind: 'isDirectory'; path: string }
  | { kind: 'scanGitMarker'; path: string }
  | { kind: 'resolveRealPath'; path: string }

type GitRepoCommandResult = string | boolean | GitMarkerScanResult | null

export type GitRepoCommands<T> = Generator<GitRepoCommand, T, GitRepoCommandResult>

export function* gitRepoOutput(args: string[], options: { cwd: string }): GitRepoCommands<string> {
  return (yield { kind: 'git', args, cwd: options.cwd }) as string
}

export function* gitRepoIsDirectory(path: string): GitRepoCommands<boolean> {
  return (yield { kind: 'isDirectory', path }) as boolean
}

export function* gitRepoScanMarker(path: string): GitRepoCommands<GitMarkerScanResult> {
  return (yield { kind: 'scanGitMarker', path }) as GitMarkerScanResult
}

export function* gitRepoResolveRealPath(path: string): GitRepoCommands<string | null> {
  return (yield { kind: 'resolveRealPath', path }) as string | null
}

async function resolveRealPathAsync(path: string): Promise<string | null> {
  try {
    return await realpath.native(path)
  } catch {
    try {
      return await realpath(path)
    } catch {
      return null
    }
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

export function runGitRepoCommandsSync<T>(commands: GitRepoCommands<T>): T {
  let step = commands.next()
  while (!step.done) {
    const command = step.value
    try {
      if (command.kind === 'git') {
        // Host Git on purpose: read-only detection of whether and where a folder is a repo.
        step = commands.next(gitExecFileSync(command.args, { cwd: command.cwd, hostGit: true }))
      } else if (command.kind === 'isDirectory') {
        let isDir = false
        try {
          isDir = statSync(command.path, { throwIfNoEntry: false })?.isDirectory() ?? false
        } catch {
          isDir = false
        }
        step = commands.next(isDir)
      } else if (command.kind === 'scanGitMarker') {
        step = commands.next(scanGitMarkerSync(command.path))
      } else {
        step = commands.next(resolveRealPathSync(command.path))
      }
    } catch (error) {
      step = commands.throw(error)
    }
  }
  return step.value
}
