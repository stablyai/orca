import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { detachedDesktopSession } from '../../test-runtime/environment/detached-desktop-session.mjs'

const STARTED = 'agent-started'

/** Sets the server up like a host with no readable boot id: it cannot record which agents it owns. */
export function prepareAgentLaunchSmoke(folder, userDataDir) {
  const ownershipDir = join(userDataDir, 'provider-processes')
  mkdirSync(ownershipDir, { recursive: true })
  chmodSync(ownershipDir, 0o755)
  const binDir = join(folder, 'agents')
  mkdirSync(binDir)
  writeFileSync(
    join(binDir, 'omp'),
    `#!/bin/sh\ncase "$1" in acp) : > "$HOME/${STARTED}" ;; *) echo 'omp 99.0.0' ;; esac\n`,
    { mode: 0o755 }
  )
  // An empty home and a plain shell keep this machine's own agents off the server's PATH.
  return {
    ...detachedDesktopSession(process.env, folder),
    HOME: folder,
    SHELL: '/bin/sh',
    PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`
  }
}

/** The program must start agents through itself: it is no Node, and there may be none on the host. */
export function verifyAgentLaunch(orcadBinPath, { folder, userDataDir, timeout }) {
  // The stand-in lists nothing, so this command fails; what counts is that the server started it.
  const listed = spawnSync(
    orcadBinPath,
    ['--orca-internal-child', 'cli', 'agent', 'models', '--agent', 'omp', '--json'],
    {
      cwd: folder,
      encoding: 'utf8',
      timeout,
      env: { ...process.env, ORCA_USER_DATA_PATH: userDataDir }
    }
  )
  if (!existsSync(join(folder, STARTED))) {
    throw new Error(
      `The server could not start an agent without a boot id: status=${listed.status} error=${listed.error?.message ?? 'none'} stdout=${listed.stdout} stderr=${listed.stderr}`
    )
  }
}
