import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  hostRouteForAuthority,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { isRemoteRuntimeFileOperation } from '@/runtime/files/runtime-file-routing'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  TERMINAL_PATH_CROSS_WORKSPACE_RUNTIME_CAPABILITY,
  type RuntimeTerminalPathResolution
} from '#shared/terminal/runtime-terminal-file-path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { HostFileRefusal, hostAbsentRefusal } from './host-file-refusal'
import { grantPreviewsInPlace } from '@/runtime/files/grants/in-place-file-preview'
import type { ExplicitFileOpenDestination } from './terminal-file-open-failure'
import { isHtmlFilePath } from './local-html-file-destinations'
import {
  grantPagesTextInPlace,
  grantServesInPlace,
  hostOpensGrantedFilesInPlace,
  hostSavesGrantedFiles,
  isSshWorkspaceGrantRefusal
} from '@/runtime/files/grants/runtime-terminal-artifact-grant'

export type HostWorkspaceFile = {
  kind: 'host'
  /** The host's spelling of the path, so the tab's relative path agrees with it. */
  absolutePath: string
  worktreeId: string
  worktreePath: string
  executionHostId: ExecutionHostId
  isDirectory: boolean
}

/** A path the host disowned that this computer has; the user's click here is the only authority to read it. */
export type ClientLocalFile = { kind: 'client'; isDirectory: boolean }

/** A host file outside every workspace, readable through the grant the host issued for it. */
export type HostGrantedFile = {
  kind: 'grant'
  /** The host's canonical path; the grant is bound to it. */
  absolutePath: string
  grantId: string
  isDirectory: false
  /** Older hosts mint read-only grants for chat-cited files. */
  readOnly: boolean
}

/** A host path outside every workspace confirmed by a stat-only existence check (no grant minted). */
export type HostExistingFile = {
  kind: 'exists'
  absolutePath: string
  isDirectory: boolean
}

/** Editor tab fields for a granted host file: the grant is its only read and write authority; older hosts may grant read-only. */
export function hostGrantedEditorFields(grant: HostGrantedFile): {
  terminalArtifactGrantId: string
  readOnly?: true
} {
  return { terminalArtifactGrantId: grant.grantId, ...(grant.readOnly ? { readOnly: true } : {}) }
}

export const CLIENT_LOCAL_FILE_TARGET: RuntimeClientTarget = { kind: 'local' }

/** Strips the host's relative suffix; separators are swapped 1:1, so the slice stays byte-exact. */
function workspaceRootOf(absolutePath: string, relativePath: string): string | null {
  if (relativePath === '') {
    return absolutePath
  }
  return absolutePath.replace(/\\/g, '/').endsWith(`/${relativePath}`)
    ? absolutePath.slice(0, absolutePath.length - relativePath.length - 1)
    : null
}

async function statClientLocalFile(
  environmentId: string,
  absolutePath: string
): Promise<ClientLocalFile> {
  // Why: built only on refusal, so a local file that opens costs no extra host status check.
  const hostRefusal = (): Promise<Error> => hostAbsentRefusal(environmentId, absolutePath)
  if (
    // Why: a paired web client's filesystem bridge answers from the server, not this computer.
    isPairedWebClientWindow() ||
    !(await runtimeEnvironmentSupportsCapability(
      environmentId,
      TERMINAL_PATH_CROSS_WORKSPACE_RUNTIME_CAPABILITY,
      15_000
    ))
  ) {
    throw await hostRefusal()
  }
  let stat: Awaited<ReturnType<typeof statRuntimePath>>
  try {
    stat = await statRuntimePath(
      { target: CLIENT_LOCAL_FILE_TARGET, worktreeId: null, worktreePath: null },
      absolutePath,
      userNamedFileAccess()
    )
  } catch {
    // Why: absent here too, so the host may still hold it outside its workspaces.
    throw await hostRefusal()
  }
  return { kind: 'client', isDirectory: stat.isDirectory }
}

/**
 * Opens a file another workspace holds in the clicked one, through a grant: the user can already run
 * anything on the host, so its workspace boundary guards nothing. The holder answers first, as before,
 * so missing paths, folders and this computer's files resolve unchanged; only an existing file another
 * workspace holds asks again for a grant here, and keeps the holder where a grant can't serve it.
 */
async function resolveInClickedWorkspace(
  resolveOnHost: (crossWorkspace: boolean) => Promise<RuntimeTerminalPathResolution>,
  clickedWorktreeId: string,
  environmentId: string,
  previewsInPlace: (absolutePath: string) => Promise<boolean>
): Promise<RuntimeTerminalPathResolution> {
  const holder = await resolveOnHost(true)
  if (
    holder.relativePath === null ||
    holder.worktree === clickedWorktreeId ||
    !holder.exists ||
    holder.isDirectory
  ) {
    return holder
  }
  let inPlace: RuntimeTerminalPathResolution
  try {
    inPlace = await resolveOnHost(false)
  } catch (error) {
    // Why: only the host's SSH refusal means "no grant here"; any other failure surfaces, not a switch.
    if (isSshWorkspaceGrantRefusal(error)) {
      return holder
    }
    throw error
  }
  const grant = inPlace.openTarget
  if (grant?.kind !== 'absolute-file') {
    return holder
  }
  if (grantServesInPlace(grant)) {
    return inPlace
  }
  // Why: through a symlink the grant names the target, a path the holder's file watch never reports.
  const sameSpelling =
    holder.absolutePath !== null &&
    normalizeRuntimePathForComparison(grant.absolutePath) ===
      normalizeRuntimePathForComparison(holder.absolutePath)
  if (!sameSpelling) {
    return holder
  }
  if (await grantPagesTextInPlace(environmentId, grant)) {
    return inPlace
  }
  return (await previewsInPlace(grant.absolutePath))
    ? { ...inPlace, openTarget: { ...grant, readOnly: true } }
    : holder
}

/** An unanswered probe opens the file where it lives, as before. */
async function opensInPlace(probe: Promise<boolean>): Promise<boolean> {
  try {
    return await probe
  } catch {
    return false
  }
}

export function isHostWorkspaceRoot(
  file: HostWorkspaceFile | HostGrantedFile | HostExistingFile | ClientLocalFile | null
): boolean {
  return file?.kind === 'host' && file.isDirectory && file.absolutePath === file.worktreePath
}

/** A host-resolved workspace root, such as `~/proj` from a paired pane, switches to it like an absolute root link. */
export function revealHostWorkspaceRoot(file: HostWorkspaceFile): void {
  if (isHostWorkspaceRoot(file)) {
    activateAndRevealWorkspace(file.worktreeId, { executionHostId: file.executionHostId })
  }
}

/** Where the terminal's live cwd puts a relative path, or null when its host has nothing there. Stat only. */
export async function findPathFromTerminalCwd(
  context: RuntimeFileOperationArgs,
  relativePath: string,
  source: { terminalHandle: string; cwd?: string | null; timeoutMs: number }
): Promise<string | null> {
  const environmentId = runtimeTargetEnvironmentId(context.target)
  if (!environmentId || !context.worktreeId) {
    return null
  }
  const resolved = await callHostRoute(
    hostRouteForAuthority({ endpoint: { kind: 'environment', environmentId }, at: 'local' }),
    'files.resolveTerminalPath',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      pathText: relativePath,
      ...(source.cwd ? { cwd: source.cwd } : {}),
      crossWorkspace: true,
      existenceOnly: true,
      terminal: source.terminalHandle
    },
    { timeoutMs: source.timeoutMs, background: true }
  )
  return resolved.exists ? resolved.absolutePath : null
}

/** For paired paths outside the source workspace, ask the server for an owning workspace or a file grant; only paths the host lacks fall to this computer. Null when inapplicable; rejects when neither can open. */
export async function resolveHostWorkspaceFile(
  context: RuntimeFileOperationArgs,
  absolutePath: string,
  source: {
    terminalHandle?: string | null
    hostFileOnly?: boolean
    existenceOnly?: boolean
    allowOutsideDirectory?: boolean
    openWithSystemDefault?: boolean
    explicitDestination?: ExplicitFileOpenDestination
    /** Send pathText directly to the host (e.g. a relative path resolved against live terminal cwd). */
    forceHostResolve?: boolean
    /** Pane cwd fallback used by the host only when the terminal's live cwd is unavailable. */
    cwd?: string | null
  } = {}
): Promise<HostWorkspaceFile | HostGrantedFile | HostExistingFile | ClientLocalFile | null> {
  const environmentId = runtimeTargetEnvironmentId(context.target)
  if (
    !environmentId ||
    !context.worktreeId ||
    (!source.forceHostResolve && isRemoteRuntimeFileOperation(context, absolutePath))
  ) {
    return null
  }
  const worktree = toRuntimeWorktreeSelector(context.worktreeId)
  const resolveOnHost = (crossWorkspace: boolean): Promise<RuntimeTerminalPathResolution> =>
    callHostRoute(
      hostRouteForAuthority({ endpoint: { kind: 'environment', environmentId }, at: 'local' }),
      'files.resolveTerminalPath',
      {
        worktree,
        pathText: absolutePath,
        forSave: false,
        ...(source.cwd ? { cwd: source.cwd } : {}),
        ...(crossWorkspace ? { crossWorkspace: true } : {}),
        ...(source.existenceOnly ? { existenceOnly: true } : {}),
        // Why: older hosts grant a file outside their workspaces only to the terminal that printed it.
        ...(source.terminalHandle ? { terminal: source.terminalHandle } : {})
      },
      { timeoutMs: 15_000 }
    )
  // Why the holder: a hover needs only a stat (a grant hashes the file); a download pages the holding
  // workspace's file without a grant's per-page checks; and an HTML page already previews
  // in the clicked workspace, with its relative assets served from the holder.
  const resolved =
    !source.existenceOnly &&
    !source.openWithSystemDefault &&
    !isHtmlFilePath(absolutePath) &&
    (await opensInPlace(hostOpensGrantedFilesInPlace(environmentId)))
      ? await resolveInClickedWorkspace(
          resolveOnHost,
          context.worktreeId,
          environmentId,
          async (path) =>
            source.explicitDestination !== 'editor' &&
            (await opensInPlace(grantPreviewsInPlace(environmentId, path)))
        )
      : await resolveOnHost(true)
  const relativePath = resolved.relativePath
  if (relativePath === null || !resolved.absolutePath) {
    const openTarget = resolved.openTarget
    if (openTarget?.kind === 'absolute-file') {
      // Why: a host grant means the host owns the path; it never becomes a read of this computer.
      return {
        kind: 'grant',
        absolutePath: openTarget.absolutePath,
        grantId: openTarget.grantId,
        isDirectory: false,
        readOnly: openTarget.readOnly === true || !(await hostSavesGrantedFiles(environmentId))
      }
    }
    if (resolved.exists) {
      if (
        source.existenceOnly &&
        (!resolved.isDirectory || source.allowOutsideDirectory === true)
      ) {
        return {
          kind: 'exists',
          absolutePath: resolved.absolutePath ?? absolutePath,
          isDirectory: resolved.isDirectory
        }
      }
      // Why: hosts grant files, not folders; the folder is still the host's, never this computer's.
      throw new HostFileRefusal(
        `${absolutePath} is a folder outside every workspace on its host`,
        resolved.isDirectory
          ? { reason: 'outside-directory', absolutePath: resolved.absolutePath ?? absolutePath }
          : undefined
      )
    }
    // Why: a `~` path names the host's home, never this computer's.
    if (source.hostFileOnly || /^~[\\/]/.test(absolutePath)) {
      throw new HostFileRefusal(`File not found on its host: ${absolutePath}`)
    }
    return statClientLocalFile(environmentId, absolutePath)
  }
  if (!resolved.exists) {
    throw new HostFileRefusal(`File not found on its host: ${absolutePath}`)
  }
  const worktreePath = workspaceRootOf(resolved.absolutePath, relativePath)
  if (worktreePath === null) {
    throw new HostFileRefusal(`The host answered an unexpected path for ${absolutePath}`)
  }
  return {
    kind: 'host',
    absolutePath: resolved.absolutePath,
    worktreeId: resolved.worktree,
    worktreePath,
    executionHostId: toRuntimeExecutionHostId(environmentId),
    isDirectory: resolved.isDirectory
  }
}
