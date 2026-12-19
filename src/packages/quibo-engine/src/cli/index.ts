import { NotImplementedError } from '../contracts'

/** Resolves to the process exit code. */
export async function runCli(_argv: string[]): Promise<number> {
  throw new NotImplementedError('cli')
}
