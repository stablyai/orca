import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { CLAUDE_HOOK_DRAIN_PREFIX } from '../../agent-hooks/installation/scripts/hook-stdin-contract'
import { restoreManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { getSharedManagedScriptPath } from '../../agent-hooks/installation/scripts/managed-hook-script-path'
import { resolveProviderExecPath } from '../../provider-process/provider-exec-path'

async function bundledDrain() {
  const bytes = await readFile(resolveProviderExecPath())
  const digest = createHash('sha256').update(bytes).digest('hex')
  const path = getSharedManagedScriptPath(`${CLAUDE_HOOK_DRAIN_PREFIX}${digest}`)
  return { bytes, path }
}

export async function installClaudeHookDrain(
  status: AgentHookInstallStatus,
  shouldContinue?: () => boolean
): Promise<AgentHookInstallStatus> {
  if (process.platform === 'linux' && status.state === 'installed') {
    try {
      const { bytes, path } = await bundledDrain()
      if (shouldContinue?.() !== false) {
        await restoreManagedScript(path, bytes)
      }
    } catch {
      // The portable drain is already registered.
    }
  }
  return status
}

/** A shared home may contain a different host's ELF. Only probe bytes from this host's bundle. */
export async function verifiedClaudeHookDrain(
  env: Record<string, string>,
  cwd: string
): Promise<string | undefined> {
  if (process.platform !== 'linux' || !env.HOME || !isAbsolute(env.HOME)) {
    return undefined
  }
  try {
    const { bytes, path } = await bundledDrain()
    if (
      dirname(path) !== join(env.HOME, '.orca', 'agent-hooks') ||
      !(await readFile(path)).equals(bytes)
    ) {
      return undefined
    }
    const reply = await runProcess({
      program: path,
      args: ['--drain-hook-stdin'],
      env,
      cwd,
      timeoutMs: 1000,
      maxOutputBytes: 16,
      killOnOutputLimit: true
    })
    if (
      reply.code === 0 &&
      !reply.signal &&
      !reply.timedOut &&
      !reply.outputTruncated &&
      reply.stdout === '{}\n' &&
      reply.stderr === ''
    ) {
      return path
    }
  } catch {
    // An unavailable bundle, publication or loader leaves the hook on the portable drain.
  }
  return undefined
}
