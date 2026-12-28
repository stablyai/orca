import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { normalizeTypedName } from '#shared/text/typed-name-normalization'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

const GROUP_LIST_HINT = 'Run `orca project-group list` to see the ids.'

/** The group of the folder workspace whose terminal runs this command; its env is meaningless to another machine. */
function callerProjectGroupId(client: RuntimeClient): string {
  const id = process.env.ORCA_PROJECT_GROUP_ID?.trim()
  if (client.isRemote || !id) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--project-group current works only from a folder workspace terminal on this machine. Pass a group id or name instead. ${GROUP_LIST_HINT}`
    )
  }
  return id
}

/** An exact id wins over a name, so a group named like another group's id cannot hijack it. */
export async function resolveProjectGroupId(
  client: RuntimeClient,
  selector: string,
  replayOnly = false
): Promise<string> {
  if (replayOnly && selector !== 'current') {
    return selector
  }
  if (selector === 'current') {
    return callerProjectGroupId(client)
  }
  const groups = (await client.call<RpcResultByMethod['projectGroup.list']>('projectGroup.list'))
    .result.groups
  if (groups.some((group) => group.id === selector)) {
    return selector
  }
  const named = groups.filter(
    (group) => normalizeTypedName(group.name) === normalizeTypedName(selector)
  )
  const [match] = named
  if (named.length === 1 && match) {
    return match.id
  }
  if (named.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous --project-group ${selector}: ${named.length} groups are named that. Use the group id.`,
      {
        knownGroups: named.map((group) => ({ id: group.id, name: group.name })),
        nextSteps: named.map((group) => `Use --project-group ${group.id} for ${group.name}.`)
      }
    )
  }
  throw new RuntimeClientError(
    'selector_not_found',
    `No project group matches --project-group ${selector}. ${GROUP_LIST_HINT}`
  )
}
