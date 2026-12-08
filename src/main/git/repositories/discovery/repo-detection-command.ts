import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitExecFileSync } from '../../command-runner/git-exec-file-sync'

type GitRepoCommand = { args: string[]; cwd: string }
export type GitRepoCommands<T> = Generator<GitRepoCommand, T, string>

export function* gitRepoOutput(args: string[], options: { cwd: string }): GitRepoCommands<string> {
  return yield { args, cwd: options.cwd }
}

export function readGitPathOutput(output: string): string {
  return output.endsWith('\n') ? output.slice(0, -1) : output
}

export function* readGitWorktreeRootCommands(path: string): GitRepoCommands<string | null> {
  const output = yield* gitRepoOutput(['rev-parse', '--is-inside-work-tree', '--show-toplevel'], {
    cwd: path
  })
  const firstNewline = output.indexOf('\n')
  if (firstNewline === -1 || output.slice(0, firstNewline).trim() !== 'true') {
    return null
  }
  return readGitPathOutput(output.slice(firstNewline + 1)) || null
}

// One decision tree keeps Git failures and marker fallbacks identical across both callers.
export async function runGitRepoCommands<T>(commands: GitRepoCommands<T>): Promise<T> {
  let step = commands.next()
  while (!step.done) {
    const command = step.value
    try {
      const { stdout } = await gitExecFileAsync(command.args, {
        cwd: command.cwd,
        // Host Git on purpose: read-only detection of whether and where a folder is a repo.
        hostGit: true,
        timeout: 15_000
      })
      step = commands.next(stdout)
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
      // Host Git on purpose: read-only detection of whether and where a folder is a repo.
      step = commands.next(gitExecFileSync(command.args, { cwd: command.cwd, hostGit: true }))
    } catch (error) {
      step = commands.throw(error)
    }
  }
  return step.value
}
