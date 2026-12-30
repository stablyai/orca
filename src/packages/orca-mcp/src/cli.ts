import { readFileSync } from 'node:fs'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { OUTBOUND_WEBHOOKS_RUNTIME_CAPABILITY } from '#shared/outbound-webhooks/outbound-webhook-types'
import { defaultConnectionConfigPath, pairAndSaveConnection } from './connection-store'
import { OrcaRpcClient, resolveOrcaClientMode } from './orca-client'
import { serveLoopbackHttp, serveStdio } from './server'

function parseArgs(argv: string[]) {
  const flags = new Map<string, string | true>()
  const positionals: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) {
      flags.set(key, next)
      i += 1
    } else {
      flags.set(key, true)
    }
  }
  return { command: positionals[0] ?? 'serve', flags }
}

function printHelp(): void {
  console.error(`orca-mcp — Standalone MCP server for Orca

Usage:
  orca-mcp pair [--code <orca://pair?...>] [--config <path>]
      Pair with a remote Orca host (run \`orca pair --address <host> --grant-webhooks\` on the host).
      Reads from --code, ORCA_PAIRING_CODE, or stdin.

  orca-mcp status [--local] [--config <path>]
      Verify connectivity and check whether the Orca host supports outbound webhooks.

  orca-mcp [--stdio | --http [--port 8788]] [--local] [--config <path>]
      Start the MCP server (stdio by default, or loopback-only Streamable HTTP on 127.0.0.1).
      No inbound auth is required on MCP; cross-machine auth is enforced on the paired Orca leg.
`)
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2))
  if (flags.has('help') || command === 'help') {
    printHelp()
    return
  }

  const configFlag = flags.get('config')
  const configPath = typeof configFlag === 'string' ? configFlag : defaultConnectionConfigPath()

  if (command === 'pair') {
    const codeFlag = flags.get('code')
    const code =
      (typeof codeFlag === 'string' ? codeFlag : undefined) ??
      process.env.ORCA_PAIRING_CODE?.trim() ??
      (!process.stdin.isTTY ? readFileSync(0, 'utf-8').trim() : undefined)
    if (!code) {
      console.error('Missing pairing code. Pass --code, set ORCA_PAIRING_CODE, or pipe via stdin.')
      process.exitCode = 1
      return
    }
    const result = await pairAndSaveConnection(code, configPath)
    console.log(
      JSON.stringify(
        {
          paired: true,
          configPath,
          endpoint: result.saved.endpoint,
          hostName: result.saved.hostName ?? null,
          hostVersion: result.hostVersion,
          ticketExchanged: result.exchanged,
          supportsOutboundWebhooks: result.supportsOutboundWebhooks
        },
        null,
        2
      )
    )
    return
  }

  const mode = resolveOrcaClientMode({
    local: flags.has('local'),
    configPath
  })
  const client = new OrcaRpcClient(mode)

  if (command === 'status') {
    const status = await client.call<RuntimeStatus>('status.get')
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: mode.kind,
          runtimeId: status.runtimeId,
          appVersion: status.appVersion ?? null,
          supportsOutboundWebhooks:
            status.capabilities?.includes(OUTBOUND_WEBHOOKS_RUNTIME_CAPABILITY) === true
        },
        null,
        2
      )
    )
    return
  }

  if (flags.has('http')) {
    const rawPort = flags.get('port')
    const port = typeof rawPort === 'string' ? Number.parseInt(rawPort, 10) : 8788
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`Invalid --port: ${String(rawPort)}`)
      process.exitCode = 1
      return
    }
    const http = await serveLoopbackHttp(client, { port })
    console.error(`[orca-mcp] Listening on ${http.url} (mode=${mode.kind})`)
    const stop = () => {
      void http.close().finally(() => process.exit(0))
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    return
  }

  await serveStdio(client)
}

main().catch((error) => {
  console.error('[orca-mcp] Fatal error:', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
