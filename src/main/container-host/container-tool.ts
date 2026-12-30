import { access } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import type { ContainerHostSupport } from '#shared/container-host/container-host-types'

// An app that starts from the Finder has no /usr/local/bin in its PATH.
const CONTAINER_TOOL = '/usr/local/bin/container'

export async function readContainerHostSupport(): Promise<ContainerHostSupport> {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    return 'unsupported'
  }
  return (await pathExists(CONTAINER_TOOL)) ? 'ready' : 'needs-tool'
}

export function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

/** Runs Apple's `container` tool and returns its output. Throws with the end of its error text. */
export async function runContainerTool(
  args: readonly string[],
  timeoutMs = 60_000,
  input?: string
): Promise<string> {
  const result = await runProcess({ program: CONTAINER_TOOL, args, timeoutMs, input })
  if (result.code !== 0) {
    const reason = result.timedOut ? 'It took too long.' : result.stderr.trim().slice(-1500)
    throw new Error(`container ${args[0]} failed: ${reason}`)
  }
  return result.stdout
}

export async function ensureContainerService(): Promise<void> {
  try {
    await runContainerTool(['system', 'status'])
  } catch {
    await runContainerTool(['system', 'start', '--enable-kernel-install'], 5 * 60_000)
  }
}

/** Null when the container does not exist. */
export async function readContainerState(name: string): Promise<string | null> {
  const containers: { id: string; status: { state: string } }[] = JSON.parse(
    await runContainerTool(['list', '--all', '--format', 'json'])
  )
  return containers.find((container) => container.id === name)?.status.state ?? null
}
