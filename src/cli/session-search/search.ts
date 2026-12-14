import { createSessionSearchClient } from '../../shared/ai-vault/search/ai-vault-search-client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  formatSessionSearchResponse,
  formatSessionSearchStatus
} from './agent-session-search-format'
import type { CommandHandler } from '../dispatch/dispatch'
import { isLocalEnvironmentSelector, LOCAL_ENVIRONMENT } from '../hosts/local-environment-selector'
import { describeRemoteServerSelection } from '../hosts/remote-server-selection'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { parseSearchCommand } from './search-command-arguments'

export const MALFORMED_CURSOR_MESSAGE =
  'The host did not recognise that --cursor value. Cursors belong to one query on one host; re-run the search without --cursor.'

// Reuse contract compatibility and exposure policy: paired runtimes are relay callers.
function createCliSessionSearch(client: RuntimeClient) {
  let lastEnvelope: RuntimeRpcSuccess<unknown> | undefined
  const search = createSessionSearchClient(
    async (method, params) => {
      lastEnvelope = await client.call(method, params)
      return lastEnvelope.result
    },
    client.isRemote ? 'relay' : 'runtime'
  )
  // A synthesized refusal has no runtime envelope; do not claim an unobserved runtime identity.
  const envelope = <TResult>(result: TResult): RuntimeRpcSuccess<TResult> =>
    lastEnvelope
      ? { ...lastEnvelope, result }
      : { id: 'local', ok: true, result, _meta: { runtimeId: 'client' } }
  return { search, envelope }
}

/** The flag that sends the next page to the host this page came from. */
export function nextPageServerFlag(
  flags: ReadonlyMap<string, string | boolean>
): string | undefined {
  // Why: without the local pin, an inherited ORCA_ENVIRONMENT or pairing code would send page 2 to a paired server.
  return isLocalEnvironmentSelector(flags.get('environment'))
    ? `--environment ${LOCAL_ENVIRONMENT}`
    : describeRemoteServerSelection(flags)?.flag
}

export const SEARCH_HANDLERS: Record<string, CommandHandler> = {
  search: async ({ client, flags, json }) => {
    const command = parseSearchCommand(flags)
    const { search, envelope } = createCliSessionSearch(client)
    if (command.kind === 'index-status') {
      printResult(envelope(await search.searchStatus()), json, formatSessionSearchStatus)
      return
    }
    const response = await search.searchSessions(command.request)
    if (response.kind === 'malformed-cursor') {
      throw new RuntimeClientError('invalid_argument', MALFORMED_CURSOR_MESSAGE)
    }
    const invocation = {
      request: command.request,
      serverFlag: nextPageServerFlag(flags)
    }
    printResult(envelope(response), json, (value) => formatSessionSearchResponse(value, invocation))
  }
}
