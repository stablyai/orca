import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { unescapeLsofName } from '../../shared/process-observation/lsof-name-unescape'
import { runPsInProcess } from '../../shared/process-observation/darwin/libproc-process-table'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { runPortScanCommand } from './port-scan-command-client'
import {
  PORT_SCAN_COMMAND_TIMEOUT_MS,
  PortScanCommandTimeoutError,
  portScanCommandTimeoutMessage
} from './port-scan-command-protocol'
import type { ProcessMetadata } from './local-workspace-port-scan-state'

const PS_MAX_OUTPUT_BYTES = 2 * 1024 * 1024

export type DarwinProcessMetadataOptions = {
  background?: boolean
  freshArgv?: boolean
}

async function readDarwinProcessCommandsInProcess(
  args: readonly string[],
  deadline?: number,
  options?: DarwinProcessMetadataOptions
): Promise<string | null> {
  if (deadline !== undefined && performance.now() >= deadline) {
    throw new Error('Port ownership verification timed out.')
  }
  const timeoutMs =
    deadline === undefined
      ? PORT_SCAN_COMMAND_TIMEOUT_MS
      : Math.max(1, Math.min(PORT_SCAN_COMMAND_TIMEOUT_MS, Math.ceil(deadline - performance.now())))
  const inProcess = await runPsInProcess(args, {
    env: psLocaleEnvironment(),
    timeoutMs,
    maxOutputBytes: PS_MAX_OUTPUT_BYTES,
    background: options?.background,
    freshArgv: options?.freshArgv,
    callerRunsPs: true
  })
  if (!inProcess) {
    return null
  }
  if (inProcess.stalled || inProcess.timedOut) {
    throw new PortScanCommandTimeoutError(portScanCommandTimeoutMessage('/bin/ps', timeoutMs))
  }
  if (inProcess.outputTruncated) {
    throw new Error('Port scan output is too large.')
  }
  if (inProcess.signal || inProcess.stderr || inProcess.code !== 0) {
    throw new Error('Port scan observation is unavailable.')
  }
  return inProcess.stdout
}

export async function loadDarwinProcessMetadata(
  pids: Set<number>,
  deadline?: number,
  options?: DarwinProcessMetadataOptions
): Promise<Map<number, ProcessMetadata>> {
  const result = new Map<number, ProcessMetadata>()
  const pidList = Array.from(pids).join(',')
  if (!pidList) {
    return result
  }

  // Why (#11161): sequential, not Promise.all — the probe worker dispatches one
  // command at a time, so issuing both at once would only queue the second.
  const cwdOutput = await runPortScanCommand(
    '/usr/sbin/lsof',
    ['-O', ...LSOF_NONBLOCKING_ARGS, '-a', '-p', pidList, '-d', 'cwd', '-Fn'],
    'attribution',
    undefined,
    deadline
  )
  const psArgs = ['-p', pidList, '-o', 'pid=', '-o', 'lstart=', '-o', 'command=']
  const commandStdout =
    (await readDarwinProcessCommandsInProcess(psArgs, deadline, options)) ??
    (await runPortScanCommand('/bin/ps', psArgs, 'attribution', undefined, deadline)).stdout

  let currentPid: number | null = null
  for (const line of cwdOutput.stdout.split('\n')) {
    if (line.startsWith('p')) {
      const pid = Number.parseInt(line.slice(1), 10)
      currentPid = Number.isFinite(pid) ? pid : null
    } else if (line.startsWith('n') && currentPid != null) {
      result.set(currentPid, {
        ...result.get(currentPid),
        cwd: unescapeLsofName(line.slice(1)) || undefined
      })
    }
  }

  for (const line of commandStdout.split('\n')) {
    // The scan's en_US locale gives BSD ps a fixed-width lstart, e.g. Thu Sep  3 16:02:01 2026.
    const match = line.match(/^\s*(\d+)\s+(.{24})(?:\s+(.*))?$/)
    if (!match) {
      continue
    }
    const pid = Number.parseInt(match[1], 10)
    const creationTimeMs = Date.parse(match[2])
    result.set(pid, {
      ...result.get(pid),
      creationTimeMs: Number.isFinite(creationTimeMs) ? creationTimeMs : undefined,
      commandLine: match[3]?.trim() || undefined
    })
  }

  return result
}
