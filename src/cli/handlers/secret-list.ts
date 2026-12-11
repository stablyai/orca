// `orca secret list`: names and "has a value" only (projects on Orca Cloud, D3). Values never cross.
import type { CommandHandler } from '../dispatch/dispatch'
import {
  SECRETS_LIST_METHOD,
  type SecretListEntry,
  type SecretsListParams,
  type SecretsListResult
} from '../../shared/secret-list-contract'

export function formatSecretList(result: SecretsListResult): string[] {
  if (result.secrets.length === 0) {
    return [
      result.cloud
        ? 'No secrets in this workspace. Ask for one with: orca secret request NAME --reason "<why>"'
        : 'No secrets declared for this project.'
    ]
  }
  const width = Math.max(...result.secrets.map((entry) => entry.name.length))
  return result.secrets.map((entry: SecretListEntry) => {
    const state = entry.hasValue ? 'set' : entry.required ? 'not set (required)' : 'not set'
    const note = entry.description ? `  ${entry.description}` : ''
    return `${entry.name.padEnd(width)}  ${state}${note}`
  })
}

export const SECRET_LIST_HANDLERS: Record<string, CommandHandler> = {
  'secret list': async ({ client, json }) => {
    const worktreeId = process.env.ORCA_WORKTREE_ID || undefined
    const params: SecretsListParams = worktreeId ? { worktreeId } : {}
    const { result } = await client.call<SecretsListResult>(SECRETS_LIST_METHOD, params)
    if (json) {
      console.log(JSON.stringify(result))
      return
    }
    for (const line of formatSecretList(result)) {
      console.log(line)
    }
  }
}
