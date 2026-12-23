import { readFile } from 'node:fs/promises'
import type { BrokerAnswer, BrokerOperation } from '../contracts'
import type { Exec } from '../runner/orca/orca-cli'
import { withoutCredentials } from './credential-names'

/** The git and `gh` calls of this engine that need a credential; null for one that does not. */
export async function brokerOperationOf(
  program: string,
  args: readonly string[]
): Promise<BrokerOperation | 'refused' | null> {
  if (program === 'gh') {
    if (args[0] !== 'pr' || args[1] !== 'create') {
      return { kind: 'gh-read', args: [...args] }
    }
    const option = (name: string) =>
      args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
    return {
      kind: 'pr-open',
      title: option('title'),
      body: await readFile(option('body-file'), 'utf8')
    }
  }
  if (program !== 'git') {
    return null
  }
  switch (args[0]) {
    case 'push':
      return { kind: 'push' }
    case 'fetch': {
      const branch = /^\+?refs\/heads\/([^:]+):/.exec(args[2] ?? '')?.[1]
      return branch ? { kind: 'fetch', branch } : 'refused'
    }
    // Asked only after a failed push, which has already looked.
    case 'ls-remote':
      return 'refused'
    default:
      return null
  }
}

/** Runs everything else as before, but without the engine's own credentials: hooks and scripts of a repository run there. */
export function brokeredExec(
  exec: Exec,
  run: (operation: BrokerOperation) => Promise<BrokerAnswer>
): Exec {
  return async (program, args, cwd, env, timeoutMs) => {
    const operation = await brokerOperationOf(program, args)
    if (operation === null) {
      return exec(program, args, cwd, { ...withoutCredentials(), ...env }, timeoutMs)
    }
    if (operation === 'refused') {
      return { code: 1, stdout: '', stderr: '' }
    }
    const { ok, output } = await run(operation)
    return ok ? { code: 0, stdout: output, stderr: '' } : { code: 1, stdout: '', stderr: output }
  }
}
