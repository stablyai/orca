import { parseDshModelTuple } from '../../../../../shared/agent-session/options/model-catalog/dsh-model-id'
import type { LocalModelProviderIconId } from '../../../../../shared/native-chat/input/session-options/model-provider-icons'

type ModelProvider = { id: LocalModelProviderIconId | 'qoder'; name: string }

const tokenSwitch = { id: 'tokenswitch', name: 'Token Switch' } as const
const providers = new Map<string, ModelProvider>([
  ['tokenswitch', tokenSwitch],
  ['token switch', tokenSwitch],
  ['luma', { id: 'luma', name: 'Luma' }],
  ['qoder', { id: 'qoder', name: 'Qoder' }]
])

function providerFromModelId(value: string): ModelProvider | undefined {
  const tuple = parseDshModelTuple(value)
  const slash = value.indexOf('/')
  const route = tuple?.[0] ?? (slash > 0 && slash < value.length - 1 ? value.slice(0, slash) : '')
  return providers.get(route.toLowerCase())
}

export function modelProviderPresentation(
  value: string,
  label: string
): { label: string; provider: ModelProvider | undefined } {
  const route = providerFromModelId(value)
  const separator = label.lastIndexOf(' · ')
  const suffixLabel = separator > 0 ? label.slice(separator + 3) : ''
  const suffix = providers.get(suffixLabel.trim().toLowerCase())
  const provider = route ?? suffix
  if (!provider) {
    return { label, provider: undefined }
  }
  const model = suffix ? label.slice(0, separator) : label
  return { label: `${model} · ${provider.name}`, provider }
}
