// `opencode debug config` lists the resolved config documents; OpenCode 2 keeps the effective
// model in the last document that declares one, and every provider's display name beside it.
// Reading it lets a worker wait for the catalog that offers that model instead of trusting the
// fallback the TUI paints before the catalog loads.

import { runProcess } from '@orca/process-host'

const MAX_CONFIG_OUTPUT_BYTES = 2 * 1024 * 1024
const MAX_MODEL_REF_LENGTH = 512
const DEBUG_CONFIG_TIMEOUT_MS = 2_000

export type OpenCodeConfiguredModel = {
  providerID: string
  modelID: string
  variant?: string
  /** The name OpenCode paints for the provider, falling back to its id. */
  providerName: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function trimToLength(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
    ? value.trim()
    : undefined
}

function parseModelRef(
  value: string
): { providerID: string; modelID: string; variant?: string } | null {
  const ref = value.trim()
  if (ref.length === 0 || ref.length > MAX_MODEL_REF_LENGTH) {
    return null
  }
  const slash = ref.indexOf('/')
  if (slash <= 0 || slash === ref.length - 1) {
    return null
  }
  const providerID = ref.slice(0, slash)
  const rest = ref.slice(slash + 1)
  const hash = rest.indexOf('#')
  const modelID = hash === -1 ? rest : rest.slice(0, hash)
  const variant = hash === -1 ? undefined : rest.slice(hash + 1)
  if (!modelID || (variant !== undefined && variant.length === 0)) {
    return null
  }
  return { providerID, modelID, ...(variant ? { variant } : {}) }
}

function readDocumentModel(document: unknown): {
  providerID: string
  modelID: string
  variant?: string
} | null {
  if (!isRecord(document) || !isRecord(document.info)) {
    return null
  }
  const model = document.info.model
  if (typeof model === 'string') {
    return parseModelRef(model)
  }
  if (isRecord(model)) {
    const providerID = trimToLength(model.providerID, MAX_MODEL_REF_LENGTH)
    const modelID = trimToLength(model.model, MAX_MODEL_REF_LENGTH)
    if (!providerID || !modelID) {
      return null
    }
    const variant = trimToLength(model.variant, MAX_MODEL_REF_LENGTH)
    return { providerID, modelID, ...(variant ? { variant } : {}) }
  }
  return null
}

function readProviderNames(document: unknown): Map<string, string> {
  const names = new Map<string, string>()
  if (!isRecord(document) || !isRecord(document.info) || !isRecord(document.info.providers)) {
    return names
  }
  for (const [providerID, provider] of Object.entries(document.info.providers)) {
    if (!isRecord(provider)) {
      continue
    }
    const name = trimToLength(provider.name, MAX_MODEL_REF_LENGTH)
    if (name) {
      names.set(providerID, name)
    }
  }
  return names
}

/** Last document declaring a model wins, as the TUI resolves the config list. */
export function parseOpenCodeConfiguredModel(output: string): OpenCodeConfiguredModel | null {
  let documents: unknown
  try {
    documents = JSON.parse(output)
  } catch {
    return null
  }
  if (!Array.isArray(documents)) {
    return null
  }
  let selected: ReturnType<typeof readDocumentModel> = null
  const providerNames = new Map<string, string>()
  for (const document of documents) {
    selected = readDocumentModel(document) ?? selected
    for (const [providerID, name] of readProviderNames(document)) {
      if (!providerNames.has(providerID)) {
        providerNames.set(providerID, name)
      }
    }
  }
  if (!selected) {
    return null
  }
  return {
    ...selected,
    providerName: providerNames.get(selected.providerID) ?? selected.providerID
  }
}

/** Short-lived probe; a failure leaves the launch exactly as it was before the fix. */
export async function probeOpenCodeConfiguredModel(options: {
  executable: string
  cwd?: string
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
}): Promise<OpenCodeConfiguredModel | null> {
  try {
    const result = await runProcess({
      program: options.executable,
      args: ['debug', 'config'],
      cwd: options.cwd,
      env: options.env,
      timeoutMs: DEBUG_CONFIG_TIMEOUT_MS,
      maxOutputBytes: MAX_CONFIG_OUTPUT_BYTES,
      ...(options.signal ? { signal: options.signal } : {})
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      return null
    }
    return parseOpenCodeConfiguredModel(result.stdout)
  } catch {
    return null
  }
}
