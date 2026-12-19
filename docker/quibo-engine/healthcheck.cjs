// Healthy means an authenticated /connect answers, which also needs the database.
const dist = '/app/src/packages/quibo-engine/dist'
const { CONNECT_PATH, PROTOCOL_HEADER, PROTOCOL_VERSION } = require(`${dist}/api/protocol.js`)
const { DEFAULT_PORT, ENV_KEYS, readEnvFile } = require(`${dist}/service/env-file.js`)

async function main() {
  const env = readEnvFile('/data/engine.env')
  const host = env[ENV_KEYS.host] ?? '127.0.0.1'
  const address = host.includes(':') ? `[${host}]` : host
  const port = env[ENV_KEYS.port] ?? DEFAULT_PORT
  const response = await fetch(`http://${address}:${port}${CONNECT_PATH}`, {
    headers: {
      authorization: `Bearer ${env[ENV_KEYS.token]}`,
      [PROTOCOL_HEADER]: String(PROTOCOL_VERSION)
    },
    signal: AbortSignal.timeout(4000)
  })
  console.log(response.status, await response.text())
  process.exitCode = response.ok ? 0 : 1
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
