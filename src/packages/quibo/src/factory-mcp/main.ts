import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import { createHerdrAdapter } from '../adapters/herdr'
import { createOrcaAdapter } from '../adapters/orca'
import { connectMessagesClient } from '../bridge/mcp-client'
import { createPgReader, type PgReader } from '../bridge/pg-reader'
import { createTicketCli } from '../bridge/ticket-cli'
import { loadHubConfig, type SecretRef } from '../hub/schema'
import { resolveSecret } from '../secrets/secret-store'
import { createActionTools, type ActionProjectSource } from './action-tools'
import { startFactoryMcpServer } from './http-server'
import { createReadTools, type FactoryProjectSource } from './read-tools'

const USAGE = `quibo factory MCP (off unless started)
  --hub <dir>            project hub root; repeatable, the folder name is the project id
  --host <addr>          127.0.0.1 (default) or tailscale
  --port <n>             default 7733
  --owner <name>         name that means the human; repeatable, default "human"
  token, one of:
  --token-env <NAME>
  --token-env-file <file> --token-key <KEY>
  --token-keychain <service>
  second token that may also act (message, pause, resume), off unless given:
  --act-token-env <NAME>
  --act-token-env-file <file> --act-token-key <KEY>
  --act-token-keychain <service>`

function projectSource(root: string): FactoryProjectSource & ActionProjectSource {
  const config = loadHubConfig(root)
  const { engine, postgres, host, mcp } = config
  let reader: Promise<PgReader> | undefined
  const adapter =
    host?.adapter === 'herdr'
      ? createHerdrAdapter()
      : host?.adapter === 'orca'
        ? createOrcaAdapter()
        : undefined
  return {
    id: basename(config.root),
    tickets: engine === undefined ? undefined : createTicketCli({ engineRoot: engine }),
    postgres:
      postgres &&
      (() => {
        // A failed connection is retried on the next call.
        reader ??= createPgReader(postgres).catch((error: unknown) => {
          reader = undefined
          throw error
        })
        return reader
      }),
    workers: adapter && (() => adapter.agents()),
    host: adapter,
    messages: mcp && (() => connectMessagesClient(mcp, { cwd: config.root }))
  }
}

function secretRef(env?: string, envFile?: string, key?: string, service?: string) {
  const ref: SecretRef | undefined = env
    ? { env }
    : envFile && key
      ? { envFile, key }
      : service
        ? { keychain: { service } }
        : undefined
  return ref
}

async function main() {
  const { values } = parseArgs({
    options: {
      hub: { type: 'string', multiple: true },
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '7733' },
      owner: { type: 'string', multiple: true },
      'token-env': { type: 'string' },
      'token-env-file': { type: 'string' },
      'token-key': { type: 'string' },
      'token-keychain': { type: 'string' },
      'act-token-env': { type: 'string' },
      'act-token-env-file': { type: 'string' },
      'act-token-key': { type: 'string' },
      'act-token-keychain': { type: 'string' }
    }
  })
  const ref = secretRef(
    values['token-env'],
    values['token-env-file'],
    values['token-key'],
    values['token-keychain']
  )
  const actRef = secretRef(
    values['act-token-env'],
    values['act-token-env-file'],
    values['act-token-key'],
    values['act-token-keychain']
  )
  if (!values.hub?.length || !ref) {
    throw new Error(USAGE)
  }
  const projects = values.hub.map(projectSource)
  if (new Set(projects.map((project) => project.id)).size !== projects.length) {
    throw new Error('Two hubs share a folder name, which is used as the project id')
  }
  const server = await startFactoryMcpServer({
    tools: createReadTools({ projects, owners: values.owner }),
    token: await resolveSecret(ref, 'factory MCP token'),
    act: actRef && {
      token: await resolveSecret(actRef, 'factory MCP act token'),
      tools: createActionTools(projects)
    },
    host: values.host,
    port: Number(values.port),
    audit: (entry) => process.stderr.write(`${JSON.stringify(entry)}\n`)
  })
  process.stderr.write(`Factory MCP listening on http://${server.address}:${server.port}/mcp\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Factory MCP failed'}\n`)
  process.exitCode = 1
})
