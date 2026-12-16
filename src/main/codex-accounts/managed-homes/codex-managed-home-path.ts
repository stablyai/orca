import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { buildPosixStdoutFence } from '../../../shared/shell/launch/posix-stdout-fence'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { parseWslUncPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import {
  assertOwnedHostCodexManagedHomePath,
  readOwnedHostCodexManagedHome
} from './host-codex-managed-home-ownership'
import {
  cleanupCreatedHostReauthHome,
  createReplacementHostManagedHome,
  retryOnWindowsEperm,
  type CreatedHostReauthHome,
  type WindowsPermissionRetryOptions
} from './host-codex-managed-home-unreadable'

export type CodexReauthHomeTarget = {
  managedHomePath: string
  createdHome?: CreatedHostReauthHome
}

const WSL_MANAGED_HOME_TIMEOUT_MS = 5_000

/** Runs a bash check in the distro, off the main thread and without the user's rc files; returns its fenced stdout. */
export type ValidateWslPath = (distro: string, script: string) => Promise<string>

const validateWslPathInDistro: ValidateWslPath = async (distro, script) => {
  // Fenced although no rc file runs here, so a stray line can never be read as the path.
  const fence = buildPosixStdoutFence(script, 'WSL')
  const result = await runWslProcess({
    distro,
    loginPath: 'none',
    script: fence.command,
    shell: 'bash',
    timeoutMs: WSL_MANAGED_HOME_TIMEOUT_MS
  })
  const payload = fence.readStdout(result.stdout)
  if (result.code !== 0 || result.timedOut || payload === null) {
    throw new Error(`The managed Codex home check in WSL ${distro} failed.`)
  }
  return payload
}

export class CodexManagedHomePath {
  constructor(
    private readonly validateWslPath: ValidateWslPath = validateWslPathInDistro,
    private readonly permissionRetry?: WindowsPermissionRetryOptions
  ) {}

  getRootPath(): string {
    return join(getAppEnvironment().getPath('userData'), 'codex-accounts')
  }

  getRoot(): string {
    const root = this.getRootPath()
    mkdirSync(root, { recursive: true })
    return root
  }

  assertHostOwnership(candidatePath: string, expectedAccountId: string): string {
    return assertOwnedHostCodexManagedHomePath({
      candidatePath,
      managedAccountsRoot: this.getRootPath(),
      systemCodexHomePath: getSystemCodexHomePath(),
      expectedAccountId
    })
  }

  readHostOwnership(candidatePath: string, expectedAccountId: string): Promise<string | null> {
    return readOwnedHostCodexManagedHome({
      candidatePath,
      managedAccountsRoot: this.getRootPath(),
      systemCodexHomePath: getSystemCodexHomePath(),
      expectedAccountId
    })
  }

  async ensureForReauthentication(account: CodexManagedAccount): Promise<CodexReauthHomeTarget> {
    const wslInfo = parseWslUncPath(account.managedHomePath)
    if (wslInfo && process.platform === 'win32') {
      await this.ensureExpectedWslHome(account, wslInfo)
      return { managedHomePath: await this.assert(account.managedHomePath, account.id) }
    }
    if (wslInfo || account.managedHomeRuntime === 'wsl') {
      return { managedHomePath: await this.assert(account.managedHomePath, account.id) }
    }

    let check: Awaited<ReturnType<typeof retryOnWindowsEperm<string>>>
    try {
      check = await retryOnWindowsEperm(
        () => this.assert(account.managedHomePath, account.id),
        this.permissionRetry
      )
    } catch (error) {
      if (!this.isMissingHomeError(error)) {
        throw error
      }
      return { managedHomePath: await this.recreateExpectedHostHome(account, error) }
    }
    if (check.kind === 'ok') {
      return { managedHomePath: check.value }
    }
    return createReplacementHostManagedHome({
      accountId: account.id,
      persistedHomePath: account.managedHomePath,
      managedAccountsRoot: this.getRootPath(),
      systemCodexHomePath: getSystemCodexHomePath(),
      originalError: check.error,
      permissionRetry: this.permissionRetry,
      assertOwnedHome: (candidatePath, expectedAccountId) =>
        this.assert(candidatePath, expectedAccountId)
    })
  }

  cleanupCreatedHostHome(created: CreatedHostReauthHome): Promise<void> {
    return cleanupCreatedHostReauthHome(created)
  }

  /** Host and mounted homes are checked synchronously; a Windows WSL home's check runs in its distro. */
  assert(candidatePath: string, expectedAccountId?: string): string | Promise<string> {
    const wslInfo = parseWslUncPath(candidatePath)
    if (!wslInfo) {
      return assertOwnedHostCodexManagedHomePath({
        candidatePath,
        managedAccountsRoot: this.getRootPath(),
        systemCodexHomePath: getSystemCodexHomePath(),
        expectedAccountId
      })
    }
    if (
      !wslInfo.linuxPath.includes('/.local/share/orca/codex-accounts/') ||
      !wslInfo.linuxPath.endsWith('/home')
    ) {
      throw new Error('Managed WSL Codex home is outside Orca account storage.')
    }
    if (
      expectedAccountId !== undefined &&
      !wslInfo.linuxPath.endsWith(`/.local/share/orca/codex-accounts/${expectedAccountId}/home`)
    ) {
      throw new Error('Managed WSL Codex home does not match its persisted account ID.')
    }
    if (process.platform === 'win32') {
      return this.assertWindowsWslPath(wslInfo, expectedAccountId)
    }
    return this.assertMountedWslPath(candidatePath, wslInfo.linuxPath, expectedAccountId)
  }

  private recreateExpectedHostHome(
    account: CodexManagedAccount,
    originalError: unknown
  ): string | Promise<string> {
    const expectedPath = join(this.getRoot(), account.id, 'home')
    if (!this.pathsEqual(account.managedHomePath, expectedPath)) {
      throw originalError
    }
    // Recreate missing homes only at this account's exact persisted Orca path.
    mkdirSync(expectedPath, { recursive: true })
    writeFileSync(join(expectedPath, '.orca-managed-home'), `${account.id}\n`, 'utf-8')
    return this.assert(expectedPath, account.id)
  }

  private async ensureExpectedWslHome(
    account: CodexManagedAccount,
    wslInfo: { distro: string; linuxPath: string }
  ): Promise<void> {
    if (
      account.managedHomeRuntime !== 'wsl' ||
      account.wslDistro !== wslInfo.distro ||
      account.wslLinuxHomePath !== wslInfo.linuxPath ||
      !wslInfo.linuxPath.endsWith(`/.local/share/orca/codex-accounts/${account.id}/home`)
    ) {
      return
    }
    const result = await runWslProcess({
      distro: wslInfo.distro,
      loginPath: 'none',
      script: [
        'set -euo pipefail',
        `candidate=${quotePosixShell(wslInfo.linuxPath)}`,
        `expected_marker=${quotePosixShell(account.id)}`,
        'marker="$candidate/.orca-managed-home"',
        'if [ -e "$candidate" ] && [ ! -f "$marker" ]; then exit 41; fi',
        'if [ -f "$marker" ] && [ "$(cat "$marker")" != "$expected_marker" ]; then exit 42; fi',
        'mkdir -p -- "$candidate"',
        'printf "%s\\n" "$expected_marker" > "$marker"'
      ].join('\n'),
      shell: 'bash',
      timeoutMs: WSL_MANAGED_HOME_TIMEOUT_MS
    })
    // Exit 41/42 refuses writing credentials into an unmarked or differently owned home.
    if (result.code !== 0 || result.timedOut) {
      throw new Error(
        `Could not prepare the managed Codex home in WSL ${wslInfo.distro} for re-authentication.`
      )
    }
  }

  private async assertWindowsWslPath(
    wslInfo: { distro: string; linuxPath: string },
    expectedAccountId?: string
  ): Promise<string> {
    try {
      const canonicalLinuxPath = (
        await this.validateWslPath(
          wslInfo.distro,
          [
            'set -euo pipefail',
            `candidate=${quotePosixShell(wslInfo.linuxPath)}`,
            'managed_root="${HOME%/}/.local/share/orca/codex-accounts"',
            'candidate_real=$(readlink -f -- "$candidate")',
            'managed_root_real=$(readlink -f -- "$managed_root")',
            'test -f "$candidate_real/.orca-managed-home"',
            ...(expectedAccountId === undefined
              ? [
                  'case "$candidate_real" in "$managed_root_real"/*/home) printf "%s\\n" "$candidate_real" ;; *) exit 35 ;; esac'
                ]
              : [
                  `expected_marker=${quotePosixShell(expectedAccountId)}`,
                  'test "$candidate_real" = "$managed_root_real/$expected_marker/home"',
                  'test "$(cat "$candidate_real/.orca-managed-home")" = "$expected_marker"',
                  'printf "%s\\n" "$candidate_real"'
                ])
          ].join('\n')
        )
      ).trim()
      if (!canonicalLinuxPath) {
        throw new Error('Managed Codex home directory does not exist on disk.')
      }
      return toWindowsWslPath(canonicalLinuxPath, wslInfo.distro)
    } catch (error) {
      throw new Error('Managed WSL Codex home is outside Orca account storage.', {
        cause: error
      })
    }
  }

  private assertMountedWslPath(
    candidatePath: string,
    linuxPath: string,
    expectedAccountId?: string
  ): string {
    if (linuxPath.split('/').includes('..')) {
      throw new Error('Managed WSL Codex home is outside Orca account storage.')
    }
    if (!existsSync(candidatePath)) {
      throw new Error('Managed Codex home directory does not exist on disk.')
    }
    const markerPath = join(candidatePath, '.orca-managed-home')
    if (!existsSync(markerPath)) {
      throw new Error('Managed Codex home is missing Orca ownership marker.')
    }
    if (
      expectedAccountId !== undefined &&
      readFileSync(markerPath, 'utf-8').trim() !== expectedAccountId
    ) {
      throw new Error('Managed WSL Codex home ownership marker does not match its account ID.')
    }
    return candidatePath
  }

  private isMissingHomeError(error: unknown): boolean {
    return (
      error instanceof Error &&
      error.message === 'Managed Codex home directory does not exist on disk.'
    )
  }

  private pathsEqual(left: string, right: string): boolean {
    const resolvedLeft = resolve(left)
    const resolvedRight = resolve(right)
    return process.platform === 'win32'
      ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
      : resolvedLeft === resolvedRight
  }
}
