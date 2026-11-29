// Which agy the host usage probe runs: the user's own, else Orca's copy where agy holds a login.

import { resolveCommandOnLocalPath } from '../../../ipc/command-path/command-path-resolver'

export type AntigravityHostProgramOptions = {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  resolveCommand?: typeof resolveCommandOnLocalPath
}

export type AntigravityHostProgram = { kind: 'found'; program: string } | { kind: 'missing' }

export async function resolveAntigravityHostProgram(
  command: string,
  options: AntigravityHostProgramOptions
): Promise<AntigravityHostProgram> {
  const { platform, env } = options
  const found = await (options.resolveCommand ?? resolveCommandOnLocalPath)(command, {
    platform,
    env
  })
  return found ? { kind: 'found', program: found } : { kind: 'missing' }
}
