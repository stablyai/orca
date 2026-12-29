// Readies a created sandbox for Orca: copies the repo in, records the host key, and builds the
// SSH recipe result Orca's relay dials.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { EphemeralVmRecipeResult } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import {
  deriveGitRemoteIdentity,
  parseGitRemoteVerboseOutput
} from '#shared/git/remotes/git-remote-identity'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { resolveCommandOnLocalPath } from '../../command-path/command-path-resolver'
import {
  OpenShellStepError,
  TRANSFER_TIMEOUT_MS,
  type CommandRunner
} from './openshell-command-runner'
import { knownHostEntriesFor, recordKnownHostEntries } from './openshell-known-hosts'
import { parseOpenShellSshConfig } from './openshell-ssh-config'

export type SandboxCheckoutArgs = {
  name: string
  gateway: string
  openshell: string
  repoPath: string
  run: CommandRunner
  /** Create's cancel-or-deadline signal; the runner already carries it for openshell and ssh. */
  signal?: AbortSignal
}

export async function checkOutRepoInSandbox(
  args: SandboxCheckoutArgs
): Promise<EphemeralVmRecipeResult> {
  const { name, openshell, repoPath, run } = args
  // Same override Orca's SSH transport honours; otherwise the ssh on PATH (macOS/Linux only).
  const ssh =
    process.env.ORCA_SYSTEM_SSH_PATH ||
    (await resolveCommandOnLocalPath('ssh', { env: process.env, cwd: repoPath }))
  if (!ssh) {
    throw new OpenShellStepError({ error: 'OpenSSH (ssh) was not found on this computer.' })
  }
  const work = await mkdtemp(path.join(tmpdir(), 'orca-openshell-'))
  try {
    // The default policy denies egress, so the repo travels as a bundle instead of a clone.
    const bundle = path.join(work, 'repo.bundle')
    const projectRoot = `/sandbox/${path.basename(repoPath)}`
    // Read HEAD before bundling, so a branch switched to mid-upload can't name a ref the bundle lacks.
    const checkoutCommand = await buildRemoteCheckoutCommand(repoPath, projectRoot)
    await gitExecFileAsync(['bundle', 'create', bundle, '--all'], {
      cwd: repoPath,
      timeout: TRANSFER_TIMEOUT_MS,
      signal: args.signal
    })
    const upload = await run(
      openshell,
      ['sandbox', 'upload', name, bundle, '/sandbox/.orca-bundle'],
      {
        timeoutMs: TRANSFER_TIMEOUT_MS
      }
    )
    if (upload.code !== 0) {
      throw new OpenShellStepError({ error: 'Uploading the repo to the sandbox failed.' })
    }

    const sshConfigResult = await run(openshell, ['sandbox', 'ssh-config', name], { quiet: true })
    const sshConfig = parseOpenShellSshConfig(sshConfigResult.stdout)
    if (sshConfigResult.code !== 0 || !sshConfig) {
      throw new OpenShellStepError({ error: `Could not read the SSH settings of sandbox ${name}.` })
    }

    const scratchKnownHosts = path.join(work, 'known_hosts')
    const setup = await run(
      ssh,
      [
        '-o',
        'BatchMode=yes',
        '-o',
        `ProxyCommand=${sshConfig.proxyCommand}`,
        // The proxy is mTLS-authenticated to the gateway, so trust the key it routes to.
        '-o',
        'StrictHostKeyChecking=accept-new',
        '-o',
        'HashKnownHosts=no',
        '-o',
        `UserKnownHostsFile=${scratchKnownHosts}`,
        '-o',
        'LogLevel=ERROR',
        '-T',
        '--',
        `${sshConfig.user}@${sshConfig.alias}`,
        checkoutCommand
      ],
      { timeoutMs: TRANSFER_TIMEOUT_MS }
    )
    if (setup.code !== 0) {
      throw new OpenShellStepError({
        error:
          'Could not check out the repo in the sandbox. The image needs git, Node.js 18+ and npm.'
      })
    }
    const entries = knownHostEntriesFor(await readFile(scratchKnownHosts, 'utf8'), sshConfig.alias)
    if (entries.length === 0) {
      throw new OpenShellStepError({ error: `Sandbox ${name} presented no SSH host key.` })
    }
    await recordKnownHostEntries(sshConfig.alias, entries)

    return {
      schemaVersion: 1,
      connection: {
        type: 'ssh',
        projectRoot,
        target: {
          label: `OpenShell ${name}`,
          host: sshConfig.alias,
          port: 22,
          username: sshConfig.user,
          proxyCommand: sshConfig.proxyCommand
        }
      },
      userData: {
        provider: 'openshell',
        resourceId: name,
        sshAlias: sshConfig.alias,
        gateway: args.gateway
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** Agents in the sandbox can read its git config, so tokens and passwords in a URL stay on this
 *  computer. An SSH user name is part of the address and stays. */
export function remoteUrlWithoutSecrets(url: string): string {
  return url
    .replace(/^((?:https?|ftps?):\/\/)[^/?#]*@/i, '$1')
    .replace(/^((?:ssh|git\+ssh|ssh\+git):\/\/[^/?#:@]*):[^/?#]*@/i, '$1@')
}

async function buildRemoteCheckoutCommand(repoPath: string, projectRoot: string): Promise<string> {
  const git = (gitArgs: string[]): Promise<string> =>
    gitExecFileAsync(gitArgs, { cwd: repoPath })
      .then((result) => String(result.stdout).trim())
      .catch(() => '')
  // Project setup matches the checkout by its identity remote: `upstream` in a fork, else usually
  // origin. The sandbox needs no others.
  const remoteList = await git(['remote', '-v'])
  const identityRemote = deriveGitRemoteIdentity(remoteList)?.remoteName
  const remotes = parseGitRemoteVerboseOutput(remoteList).filter(
    ({ name }) => name === 'origin' || name === identityRemote
  )
  const headRef =
    (await git(['symbolic-ref', '--quiet', '--short', 'HEAD'])) ||
    (await git(['rev-parse', 'HEAD']))
  const script = [
    'set -eu',
    `root=${quotePosixShell(projectRoot)}`,
    'bundle=/sandbox/.orca-bundle',
    '[ -d "$bundle" ] && bundle=$(ls "$bundle"/*.bundle | head -1)',
    'git init -q "$root"',
    'cd "$root"',
    // Mirror every ref, including origin/*, so Orca finds the base branch offline.
    'git fetch -q --update-head-ok "$bundle" "+refs/*:refs/*"',
    ...remotes.map((remote) => {
      const target = `${quotePosixShell(remote.name)} ${quotePosixShell(remoteUrlWithoutSecrets(remote.url))}`
      return `git remote add ${target} 2>/dev/null || git remote set-url ${target}`
    }),
    `git checkout -q -f ${quotePosixShell(headRef || 'HEAD')}`,
    'rm -rf /sandbox/.orca-bundle'
  ].join('\n')
  return `bash -c ${quotePosixShell(script)}`
}
