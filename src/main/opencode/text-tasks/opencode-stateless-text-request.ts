import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { createOpenCodeTextTaskHttp } from './opencode-text-task-http'

const models = lazyZodSchema(() =>
  z.array(z.object({ providerID: z.string(), id: z.string(), ...modelRoute() }))
)
const provider = lazyZodSchema(() =>
  z.object({ integrationID: z.string().optional(), ...modelRoute() })
)

function modelRoute() {
  return {
    modelID: z.string().optional(),
    package: z.string().optional(),
    settings: z.object({ baseURL: z.string().optional() }).optional(),
    variants: z.array(z.object({ id: z.string() })).optional()
  }
}

const integration = lazyZodSchema(() =>
  z.object({
    connections: z.array(
      z.object({
        type: z.string(),
        id: z.string().optional(),
        name: z.string().optional(),
        method: z.string().optional()
      })
    )
  })
)
const text = lazyZodSchema(() => z.object({ text: z.string().trim().min(1) }))
const storedKey = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    integrationID: z.string(),
    active: z.literal(true),
    value: z.object({ type: z.literal('key'), key: z.string() })
  })
)

export class OpenCodeStatelessTextRefusal extends Error {
  constructor(
    message: string,
    readonly code:
      | 'isolated_adapter_unavailable'
      | 'connection_changed'
      | 'effort_unavailable'
      | 'model_unavailable' = 'isolated_adapter_unavailable'
  ) {
    super(message)
  }
}

export type OpenCodeStatelessTextBinding = {
  baseURL: string
  packages: readonly string[]
  account: { env: string } | { id: string; key: string }
  checkCurrent: () => Promise<void>
}

async function installKey(
  request: ReturnType<typeof createOpenCodeTextTaskHttp>['request'],
  integrationID: string,
  account: { id: string; key: string },
  signal: AbortSignal
) {
  const result = storedKey.safeParse(
    await request(
      'POST',
      '/api/credential',
      {
        id: account.id,
        integrationID,
        value: { type: 'key', key: account.key },
        activate: true
      },
      signal
    )
  )
  if (
    !result.success ||
    result.data.id !== account.id ||
    result.data.integrationID !== integrationID ||
    result.data.value.key !== account.key
  ) {
    throw new OpenCodeStatelessTextRefusal(
      'OpenCode could not install the exact saved account in the private server.'
    )
  }
}

export async function requestOpenCodeStatelessText(input: {
  http: ReturnType<typeof createOpenCodeTextTaskHttp>
  model: { providerID: string; id: string; variant?: string }
  prompt: string
  signal: AbortSignal
  checkCurrent: () => void
  binding?: OpenCodeStatelessTextBinding
  explicitEffort?: boolean
}): Promise<string> {
  const { model, prompt, signal, binding } = input
  const request = input.http.request
  if (binding && 'id' in binding.account) {
    await installKey(request, model.providerID, binding.account, signal)
  }
  const available = models.parse(await request('GET', '/api/model', undefined, signal))
  const selected = available.find(
    ({ providerID, id }) => providerID === model.providerID && id === model.id
  )
  // OpenCode never invokes its npm loader for native @opencode/ai entry points.
  if (!selected?.package?.startsWith('@opencode/ai/providers/')) {
    if (binding) {
      throw new OpenCodeStatelessTextRefusal(
        'The exact model is unavailable through the bundled OpenCode text route.',
        'model_unavailable'
      )
    }
    throw new Error('The selected OpenCode model does not have a bundled stateless provider')
  }
  if (input.explicitEffort && !selected.variants?.some(({ id }) => id === model.variant)) {
    throw new OpenCodeStatelessTextRefusal(
      'The selected reasoning effort is unavailable in the isolated OpenCode model catalog.',
      'effort_unavailable'
    )
  }
  const route = provider.parse(
    await request('GET', `/api/provider/${encodeURIComponent(model.providerID)}`, undefined, signal)
  )
  const integrationID = route.integrationID ?? model.providerID
  const account = integration.parse(
    await request('GET', `/api/integration/${encodeURIComponent(integrationID)}`, undefined, signal)
  )
  const active = account.connections[0]
  if (binding) {
    if (
      route.integrationID !== model.providerID ||
      !binding.packages.includes(selected.package) ||
      route.settings?.baseURL !== binding.baseURL ||
      (selected.settings?.baseURL !== undefined && selected.settings.baseURL !== binding.baseURL) ||
      (selected.modelID !== undefined && selected.modelID !== model.id) ||
      (model.variant !== undefined && !selected.variants?.some(({ id }) => id === model.variant))
    ) {
      throw new OpenCodeStatelessTextRefusal(
        'The exact OpenCode model and variant must use the bundled provider and its verified API endpoint.',
        'model_unavailable'
      )
    }
    if (
      !('env' in binding.account
        ? active?.type === 'env' && active.name === binding.account.env
        : active?.type === 'credential' &&
          active.id === binding.account.id &&
          active.method === 'key')
    ) {
      throw new OpenCodeStatelessTextRefusal(
        'The private OpenCode server did not select the requested account.'
      )
    }
    await binding.checkCurrent()
  } else if (active?.type !== 'env') {
    throw new Error('The selected OpenCode model does not have an environment-backed connection')
  }
  input.checkCurrent()
  signal.throwIfAborted()
  const path = binding ? '/api/experimental/generate/text' : '/api/experimental/generate'
  const response = await request('POST', path, { model, prompt }, signal)
  signal.throwIfAborted()
  return text.parse(response).text
}
