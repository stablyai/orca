// Which Orca Cloud secrets are agents' model keys. They are listed with Agent API keys (one page per
// resource: .context/cloud/specs/settings-scopes.md, S4); Cloud secrets keeps the other variables.
// Stored the same way either way: this only decides which page shows a name.
import {
  AGENT_CREDENTIAL_NAMES,
  CLOUD_SWAPPED_CREDENTIALS
} from '../../../../../shared/cloud-secrets/cloud-secret-rules'
import type { CloudSecretView } from '../../../../../shared/cloud-secrets/cloud-secrets-wire'
import type { CloudSecretListModel } from './use-cloud-secrets'

const AGENT_KEY_NAMES: ReadonlySet<string> = new Set([
  ...AGENT_CREDENTIAL_NAMES,
  ...CLOUD_SWAPPED_CREDENTIALS
])

/**
 * A credential an agent or its model provider reads (ANTHROPIC_API_KEY, OPENAI_API_KEY, AWS keys…):
 * the control plane's `agent_key` kind, or a name agents read even where it is stored as `env`.
 */
export function isCloudAgentKey(secret: Pick<CloudSecretView, 'name' | 'kind'>): boolean {
  return secret.kind === 'agent_key' || AGENT_KEY_NAMES.has(secret.name)
}

/** The list with only the secrets `keep` accepts; loading and failure states pass through. */
export function filterCloudSecretList(
  model: CloudSecretListModel,
  keep: (secret: CloudSecretView) => boolean
): CloudSecretListModel {
  return model.list.status === 'ready'
    ? { ...model, list: { status: 'ready', value: model.list.value.filter(keep) } }
    : model
}
