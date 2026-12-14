import { mcpHostListFolder } from './mcp-host-list-folder'
import { setTimeout as delay } from 'node:timers/promises'
import type { McpServer } from '../../shared/mcp-servers/mcp-servers'
import { getFreshShellForegroundSnapshot } from '../../shared/process-observation/tables/process-table-snapshot-reader'
import {
  getFirstCommandToken,
  getCommandTokenPathBasename
} from '../../shared/shell/command-resolution/command-token-scanner'
import { agentRegistrationMark, listAgentProcessRoots } from '../memory/agent-process-registry'
import { readWindowsProcessTableFresh } from '../windows/windows-process-table'
import { readHostEntries, readMcpHostList, type HostEntry } from './mcp-host-list'
import { commandLaunchDigest, deliveredCommandDigests } from './session-host-mcp-delivery'

type ProcessRow = { pid: number; ppid: number; command: string; stat?: string }
type Launch = { name: string; command: string; args: string[]; digest: string }

function programName(program: string, windows: boolean): string {
  const exe = getCommandTokenPathBasename(program)
  return windows ? exe.toLowerCase().replace(/\.exe$/, '') : exe
}

function splitProgram(command: string): [string, string] {
  const token = getFirstCommandToken(command)
  if (!token) {
    return ['', '']
  }
  const end = command.indexOf(token) + token.length
  return [
    token,
    command.slice(end + (command.startsWith('"') || command.startsWith("'") ? 1 : 0)).trim()
  ]
}

function matchesCommand(command: string, launch: Launch, windows: boolean): boolean {
  const [program, args] = splitProgram(command)
  const name = programName(program, windows)
  const expected = launch.args.join(' ')
  const matches = (exe: string, tail: string) => {
    if (!exe || tail !== expected) {
      return false
    }
    if (launch.command === getCommandTokenPathBasename(launch.command)) {
      return programName(exe, windows) === programName(launch.command, windows)
    }
    return windows ? exe.toLowerCase() === launch.command.toLowerCase() : exe === launch.command
  }
  if (matches(program, args)) {
    return true
  }
  if (name === 'node' || name === 'nodejs') {
    // A command installed by npm may run as node /path/to/the-command.
    const [script, tail] = splitProgram(args)
    return !script.startsWith('-') && matches(script, tail)
  }
  return name === 'npm' && launch.command === 'npx' && args === `exec ${expected}`
}

// Only direct children count. A server's own workers and grandchildren are not separate launches.
export function countMatchingMcpProcesses(
  rows: readonly ProcessRow[],
  agents: ReadonlyMap<number, ReadonlyMap<string, string>>,
  launches: readonly Launch[],
  windows: boolean
): Map<string, number> {
  const byName = new Map(launches.map((launch) => [launch.name, launch]))
  const candidates = new Map<number, Launch[]>()
  for (const [pid, delivered] of agents) {
    const group: Launch[] = []
    for (const [name, digest] of delivered) {
      const launch = byName.get(name)
      if (!launch || launch.digest !== digest) {
        // An edited or removed sibling could have used the same command.
        group.length = 0
        break
      }
      group.push(launch)
    }
    if (group.length) {
      candidates.set(pid, group)
    }
  }
  const counts = new Map<string, number>()
  const seen = new Set<number>()
  for (const row of rows) {
    const group = candidates.get(row.ppid)
    if (!group || seen.has(row.pid) || row.stat?.startsWith('Z') || !row.command) {
      continue
    }
    const matches = group.filter((launch) => matchesCommand(row.command, launch, windows))
    if (matches.length !== 1) {
      continue
    }
    const launch = matches[0]!
    seen.add(row.pid)
    counts.set(launch.name, (counts.get(launch.name) ?? 0) + 1)
  }
  return counts
}

function liveDeliveries(mark: number) {
  const result = new Map<number, ReadonlyMap<string, string>>()
  for (const { pid, agentSessionId } of listAgentProcessRoots(mark, 'agent')) {
    const delivered = agentSessionId ? deliveredCommandDigests(agentSessionId) : undefined
    if (delivered?.size) {
      result.set(pid, delivered)
    }
  }
  return result
}

async function annotateMcpProcessCounts(
  entries: readonly HostEntry[],
  servers: McpServer[]
): Promise<void> {
  const mark = agentRegistrationMark()
  const before = liveDeliveries(mark)
  if (!before.size) {
    return
  }
  const launches = entries.flatMap(({ server }) =>
    'command' in server
      ? [
          {
            name: server.name,
            command: server.command,
            args: server.args,
            digest: commandLaunchDigest(server)
          }
        ]
      : []
  )
  const windows = process.platform === 'win32'
  const snapshot = windows ? readWindowsProcessTableFresh() : getFreshShellForegroundSnapshot()
  const rows = await Promise.race([snapshot, delay(1000, null, { ref: false })])
  if (!rows) {
    return
  }
  const live = liveDeliveries(mark)
  for (const [pid, delivery] of live) {
    if (before.get(pid) !== delivery) {
      live.delete(pid)
    }
  }
  const counts = countMatchingMcpProcesses(rows, live, launches, windows)
  for (const server of servers) {
    const count = counts.get(server.name)
    if (
      count &&
      count > 1 &&
      server.transport === 'command' &&
      !server.sharedProcess &&
      !server.plugin
    ) {
      server.matchingProcesses = count
    }
  }
}

export async function readMcpListWithCounts(folder = mcpHostListFolder()) {
  const snapshot = await readHostEntries(folder)
  const list = await readMcpHostList(folder, snapshot)
  if (
    list.servers.some(
      (server) => server.transport === 'command' && !server.sharedProcess && !server.plugin
    )
  ) {
    // Process evidence is optional even when the host cannot enumerate its processes.
    await annotateMcpProcessCounts(snapshot.entries, list.servers).catch(() => undefined)
  }
  return list
}
