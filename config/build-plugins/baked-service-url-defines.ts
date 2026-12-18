// Self-hosted service origins (and the diagnostics token URL) the builder bakes into main; unset ones become null.
// Declarations live in src/types/build-constants.d.ts.
const BAKED_SERVICE_URL_NAMES = [
  'TOPO_SOLO_RELAY_URL',
  'TOPO_CLAUDE_ARTIFACT_STORE_URL',
  'TOPO_CLOUD_API_URL',
  'TOPO_CONNECTOR_URL',
  'TOPO_DIAGNOSTICS_TOKEN_URL'
]

export function bakedServiceUrlDefines(
  env: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  return Object.fromEntries(
    BAKED_SERVICE_URL_NAMES.map((name) => [name, JSON.stringify(env[name] || null)])
  )
}
