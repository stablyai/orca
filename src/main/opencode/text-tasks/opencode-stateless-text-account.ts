import { queryOpenCodeStatelessCredential } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  OpenCodeStatelessTextRefusal,
  type OpenCodeStatelessTextBinding
} from './opencode-stateless-text-request'

const verifiedRoutes = new Map([
  [
    'openai',
    {
      baseURL: 'https://api.openai.com/v1',
      packages: ['openai/chat', 'openai/responses'],
      env: 'OPENAI_API_KEY',
      override: 'OPENAI_BASE_URL'
    }
  ],
  [
    'opencode-go',
    {
      baseURL: 'https://opencode.ai/inference/go/openai/v1',
      packages: ['openai-compatible'],
      env: undefined
    }
  ],
  [
    'anthropic',
    {
      baseURL: 'https://api.anthropic.com/v1',
      packages: ['anthropic'],
      env: 'ANTHROPIC_API_KEY',
      override: 'ANTHROPIC_BASE_URL'
    }
  ],
  [
    'google',
    {
      baseURL: 'https://generativelanguage.googleapis.com/v1beta',
      packages: ['google'],
      env: 'GOOGLE_GENERATIVE_AI_API_KEY',
      override: 'GOOGLE_GEMINI_BASE_URL'
    }
  ],
  [
    'xai',
    {
      baseURL: 'https://api.x.ai/v1',
      packages: ['xai'],
      env: 'XAI_API_KEY',
      override: 'XAI_BASE_URL'
    }
  ]
])

export const storageUnavailable =
  'OpenCode could not read the selected account store without starting or migrating it.'

function changedAccount(): never {
  throw new OpenCodeStatelessTextRefusal(
    'The selected OpenCode account changed. Reselect the connection and model.',
    'connection_changed'
  )
}

export async function openCodeStatelessAccountStore(database: string | null) {
  const selected = database
    ? await queryOpenCodeStatelessCredential({
        dbPath: database,
        select: { kind: 'accountIds', integrations: [...verifiedRoutes.keys()] }
      })
    : { kind: 'accountIds' as const, ids: [] }
  if (selected?.kind !== 'accountIds') {
    throw new Error(storageUnavailable)
  }
  const accounts = new Map(
    selected.ids.map((entry) => [entry.integrationID, JSON.stringify(entry)])
  )
  return {
    identity: [database, [...accounts]],
    hasConnection: (env: Record<string, string>) =>
      accounts.size > 0 ||
      [...verifiedRoutes.values()].some((route) => route.env && env[route.env]),
    async bind(model: string, env: Record<string, string>, sourceCurrent: () => Promise<boolean>) {
      const separator = model.indexOf('/')
      if (separator <= 0 || separator === model.length - 1) {
        throw new OpenCodeStatelessTextRefusal(
          'The selected OpenCode model must name its exact provider and model ID.',
          'model_unavailable'
        )
      }
      const provider = model.slice(0, separator)
      const route = verifiedRoutes.get(provider)
      if (!route) {
        throw new OpenCodeStatelessTextRefusal(
          'The selected OpenCode provider does not have a verified isolated API route.'
        )
      }
      if (route.override && env[route.override] !== undefined) {
        throw new OpenCodeStatelessTextRefusal(
          'The selected OpenCode provider uses a custom API endpoint.'
        )
      }
      const readAccount = async () => {
        if (!database) {
          return null
        }
        const result = await queryOpenCodeStatelessCredential({
          dbPath: database,
          select: { kind: 'credential', integrationID: provider }
        })
        if (result?.kind !== 'credential') {
          throw new OpenCodeStatelessTextRefusal(storageUnavailable)
        }
        return result.active
      }
      const active = await readAccount()
      if ((active ? JSON.stringify(active.identity) : undefined) !== accounts.get(provider)) {
        changedAccount()
      }
      const account: OpenCodeStatelessTextBinding['account'] | null = active?.value
        ? { id: active.identity.id, key: active.value.key }
        : !active && route.env && env[route.env]
          ? { env: route.env }
          : null
      if (!account) {
        throw new OpenCodeStatelessTextRefusal(
          active
            ? 'The active OpenCode credential is not a plain API key. OAuth, external credentials and configured keys cannot be transferred safely.'
            : 'The selected OpenCode provider has no API key on this account.'
        )
      }
      return {
        binding: {
          baseURL: route.baseURL,
          packages: route.packages.map((name) => `@opencode/ai/providers/${name}`),
          account,
          checkCurrent: async () => {
            if (
              JSON.stringify(await readAccount()) !== JSON.stringify(active) ||
              !(await sourceCurrent())
            ) {
              changedAccount()
            }
          }
        },
        environment: 'env' in account ? { [account.env]: env[account.env] } : {}
      }
    }
  }
}
