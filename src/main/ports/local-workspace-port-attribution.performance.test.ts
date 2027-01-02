// Perf contract for #104209: Java listeners with 100 KB+ -classpath command lines across
// multiple sockets previously transferred raw ps stdout over worker IPC (overflowing 2 MB at
// ~17 PIDs) and repeated full command-line attribution and container checks for every socket.

import { describe, expect, it, vi } from 'vitest'
import {
  attributePortsToWorkspaces,
  enrichPort,
  normalizeWorkspacePortProbes
} from './local-workspace-port-attribution'
import { DarwinPsOutput } from './port-scan-command-line'
import { WorkspacePortPathIndex } from './workspace-port-path-index'

function makeJavaClasspath(jarCount: number): string {
  return Array.from(
    { length: jarCount },
    (_, i) => `/Users/dev/.gradle/caches/modules-2/com.example.pkg${i}/lib-${i}.jar`
  ).join(':')
}

function makeJavaListener(port: number, pid: number, commandLine: string) {
  return {
    host: '127.0.0.1',
    port,
    pid,
    processName: 'java',
    cwd: '/outside',
    commandLine
  }
}

describe('workspace port scan scaling with large command lines', () => {
  it('evaluates cwd and command-line attribution once per PID across 8 listening sockets', () => {
    const probes = normalizeWorkspacePortProbes([
      { id: 'wt-1', repoId: 'repo', displayName: 'app', path: '/work/app' },
      { id: 'wt-2', repoId: 'repo', displayName: 'api', path: '/work/api' }
    ])
    const index = new WorkspacePortPathIndex(probes)
    const findCwd = vi.spyOn(index, 'findCwd')
    const findCommand = vi.spyOn(index, 'findCommand')

    const cmd1 = `/usr/bin/java -classpath ${makeJavaClasspath(1600)} com.example.One`
    const cmd2 = `/usr/bin/java -classpath ${makeJavaClasspath(2000)} com.example.Two`
    const ports = [
      makeJavaListener(8080, 1001, cmd1),
      makeJavaListener(8081, 1001, cmd1),
      makeJavaListener(8082, 1001, cmd1),
      makeJavaListener(8083, 1001, cmd1),
      makeJavaListener(9090, 1002, cmd2),
      makeJavaListener(9091, 1002, cmd2),
      makeJavaListener(9092, 1002, cmd2),
      makeJavaListener(9093, 1002, cmd2)
    ]

    const attributed = attributePortsToWorkspaces(ports, probes, index)
    const enriched = attributed.map((row) => enrichPort(row, undefined))

    expect(findCwd).toHaveBeenCalledTimes(2)
    expect(findCommand).toHaveBeenCalledTimes(2)
    expect(enriched.map((row) => row.kind)).toEqual([
      'external',
      'external',
      'external',
      'external',
      'external',
      'external',
      'external',
      'external'
    ])
  })

  it('streams 24 huge Java ps rows under the worker output cap without overflowing', () => {
    const classpath = makeJavaClasspath(1800)
    const stream = new DarwinPsOutput()
    let rawChars = 0

    for (let i = 0; i < 24; i++) {
      const cmd = `/usr/bin/java -classpath ${classpath} com.example.Svc${i} --dir=/work/svc-${i}`
      const line = ` ${2000 + i} Thu Sep  3 16:02:01 2026 ${cmd}\n`
      rawChars += line.length
      for (let offset = 0; offset < line.length; offset += 16_384) {
        stream.write(line.slice(offset, offset + 16_384))
      }
    }

    const output = stream.finish()
    const lines = output.trimEnd().split('\n')
    expect(rawChars).toBeGreaterThan(2 * 1024 * 1024)
    expect(lines).toHaveLength(24)
    expect(output.length).toBeLessThan(24 * 512)
    expect(lines[0]).toContain('--dir=/work/svc-0')
    expect(lines[23]).toContain('--dir=/work/svc-23')
  })
})
