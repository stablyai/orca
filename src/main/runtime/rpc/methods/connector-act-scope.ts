// Scoped-source validation and cloud find-match filtering for `connector.act`.
import type { ConnectorActionResponse } from '../../../../shared/connector-action-contract'
import { isRefOf } from '../../../../shared/connector-place-names'
import {
  explicitRefSourceOf,
  wrongSourceRefusal
} from '../../../../shared/connectors/chat-app-registry'
import type { ConnectorSource } from '../../../../shared/connectors/external-conversation-link'
import { ConnectorActError } from './connector-act-error'

/** Refuses any ref or explicit cross-app --workspace before dispatching; never guesses on bare workspace names. */
export function enforceScopedSource(
  source: ConnectorSource | undefined,
  ref: string | undefined,
  workspace: string | undefined
): void {
  if (source) {
    const refusal =
      wrongSourceRefusal(source, ref) ??
      wrongSourceRefusal(source, workspace, { explicitOnly: true })
    if (refusal !== null) {
      throw new ConnectorActError(refusal.code, refusal.message)
    }
    return
  }
  const refSource = ref ? explicitRefSourceOf(ref) : null
  const workspaceSource = workspace ? explicitRefSourceOf(workspace) : null
  if (refSource && workspaceSource && refSource !== workspaceSource) {
    const refusal = wrongSourceRefusal(refSource, workspace, { explicitOnly: true })!
    throw new ConnectorActError(refusal.code, refusal.message)
  }
}

/** Filters cross-app refs from scoped `find` matches without ever refusing a completed write. */
export function scopeCloudResponse(
  source: ConnectorSource | undefined,
  value: ConnectorActionResponse
): ConnectorActionResponse {
  if (!source || !value.ok || !Array.isArray(value.result.matches)) {
    return value
  }
  return {
    ...value,
    result: {
      ...value.result,
      matches: value.result.matches.filter(
        (match): boolean =>
          Boolean(match) &&
          typeof match === 'object' &&
          'ref' in match &&
          typeof match.ref === 'string' &&
          isRefOf(source, match.ref)
      )
    }
  }
}
