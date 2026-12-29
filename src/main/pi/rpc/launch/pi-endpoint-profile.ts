import { ENDPOINT_PROFILE_PROVIDER_ID } from '../../../../shared/endpoint-profiles/endpoint-profile-types'
import { writePiExtensionFile } from './pi-extension-file'

/** What the endpoint profile's launch env hands Pi; the extension reads and drops each one. */
export const PI_ENDPOINT_PROFILE_ENV = {
  name: 'ORCA_ENDPOINT_PROFILE_NAME',
  baseUrl: 'ORCA_ENDPOINT_PROFILE_BASE_URL',
  apiKey: 'ORCA_ENDPOINT_PROFILE_API_KEY',
  models: 'ORCA_ENDPOINT_PROFILE_MODELS',
  model: 'ORCA_ENDPOINT_PROFILE_MODEL'
} as const

const PI_ENDPOINT_PROFILE_EXTENSION_FILE = 'orca-endpoint-profile.ts'

// Registers the profile as one OpenAI-compatible provider. The key is held in memory and removed
// from the environment, so no command Pi runs inherits it; a reload reads the kept copy.
const PI_ENDPOINT_PROFILE_EXTENSION_SOURCE = [
  "const KEPT = Symbol.for('orca.endpointProfile')",
  `const NAMES = ${JSON.stringify(Object.values(PI_ENDPOINT_PROFILE_ENV))}`,
  'export default function (pi) {',
  '  globalThis[KEPT] ??= Object.fromEntries(NAMES.map((name) => [name, process.env[name]]))',
  '  for (const name of NAMES) delete process.env[name]',
  '  const env = globalThis[KEPT]',
  `  const baseUrl = env.${PI_ENDPOINT_PROFILE_ENV.baseUrl}`,
  `  const apiKey = env.${PI_ENDPOINT_PROFILE_ENV.apiKey}`,
  "  if (!baseUrl || !apiKey || typeof pi.registerProvider !== 'function') return",
  '  let ids = []',
  '  try {',
  `    ids = JSON.parse(env.${PI_ENDPOINT_PROFILE_ENV.models} ?? '[]')`,
  '  } catch {}',
  `  pi.registerProvider(${JSON.stringify(ENDPOINT_PROFILE_PROVIDER_ID)}, {`,
  `    name: env.${PI_ENDPOINT_PROFILE_ENV.name} || 'Endpoint profile',`,
  '    baseUrl,',
  '    apiKey,',
  "    api: 'openai-completions',",
  '    models: ids.map((id) => ({',
  '      id,',
  '      name: id,',
  '      reasoning: false,',
  "      input: ['text'],",
  '      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },',
  '      contextWindow: 128000,',
  '      maxTokens: 16384',
  '    }))',
  '  })',
  '}',
  ''
].join('\n')

export type PiEndpointProfileLaunch = { extension: string; model: string }

/** The extension and starting model for a Pi launch on an endpoint profile; null without one. */
export async function piEndpointProfileLaunch(
  env: Readonly<Record<string, string>>,
  dataDirectory: string
): Promise<PiEndpointProfileLaunch | null> {
  const model = env[PI_ENDPOINT_PROFILE_ENV.model]
  if (!env[PI_ENDPOINT_PROFILE_ENV.baseUrl] || !model) {
    return null
  }
  const extension = await writePiExtensionFile(
    dataDirectory,
    PI_ENDPOINT_PROFILE_EXTENSION_FILE,
    PI_ENDPOINT_PROFILE_EXTENSION_SOURCE
  )
  return { extension, model }
}

/** Pi's flags for it: `--provider` keeps a model id that has its own slash in one provider. */
export function piEndpointProfileArgs(launch: PiEndpointProfileLaunch | undefined): string[] {
  return launch
    ? [
        '--extension',
        launch.extension,
        '--provider',
        ENDPOINT_PROFILE_PROVIDER_ID,
        '--model',
        launch.model
      ]
    : []
}
