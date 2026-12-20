import type { ProtectedCommandResult } from '../../shared/rpc-contract/projects/protected-command-params'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveProjectIdSelector } from './project-selector'

export const requestProtectedCommand: CommandHandler = async ({ client, flags, json }) => {
  const raw = getRequiredStringFlag(flags, 'argv')
  let argv: unknown
  try {
    argv = JSON.parse(raw)
  } catch {
    throw new RuntimeClientError(
      'invalid_argument',
      'Expected --argv to be a JSON array of strings.'
    )
  }
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((arg) => typeof arg === 'string')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Supply an executable followed by arguments as a JSON array.'
    )
  }
  const params = {
    source: getRequiredStringFlag(flags, 'source'),
    variable: getRequiredStringFlag(flags, 'variable'),
    cwd: getRequiredStringFlag(flags, 'cwd'),
    argv,
    projectId: await resolveProjectIdSelector(client, getRequiredStringFlag(flags, 'project'))
  }
  if (!json) {
    console.error(
      'Waiting for approval in Project Settings → Secrets → Review command in the Orca desktop app on the execution host.'
    )
  }
  const response = await client.call<ProtectedCommandResult>(
    'project.requestProtectedCommand',
    params,
    { timeoutMs: 210_000 }
  )
  printResult(response, json, (result) => JSON.stringify(result, null, 2))
}
