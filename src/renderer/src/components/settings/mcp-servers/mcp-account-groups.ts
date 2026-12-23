import type { McpServerView } from '@/runtime/mcp-servers/mcp-servers-client'

export function groupMcpAccounts(servers: readonly McpServerView[]): {
  own: McpServerView[]
  accountNames: Map<string, string>
} {
  const groups = new Map<string, McpServerView[]>()
  const own = servers.filter((server) => {
    if (server.plugin) {
      return false
    }
    if (!server.accountGroup) {
      return true
    }
    const accounts = groups.get(server.accountGroup) ?? []
    accounts.push(server)
    groups.set(server.accountGroup, accounts)
    return accounts.length === 1
  })
  const accountNames = new Map<string, string>()
  for (const accounts of groups.values()) {
    accountNames.set(accounts[0].id, accounts.map((entry) => entry.name).join(' · '))
  }
  return { own, accountNames }
}
