/** Every call throws an Error whose message names the Win32 call and its error code. */

export type GrantAccessOptions = {
  /** Children inherit the grant (OI|CI). Only meaningful on a directory. */
  inheritable: boolean
  /**
   * SET_ACCESS: drop every explicit rule for the trustee, allow and deny, then grant exactly
   * `accessMask`. Otherwise GRANT_ACCESS: add `accessMask` to what the trustee is already allowed.
   */
  replace: boolean
}

/** The process token's user SID, e.g. `S-1-5-21-…-1001`. */
export declare function currentUserSid(): string

/**
 * One DACL entry as stored. `type` and `flags` are the raw ACE_HEADER bytes; `sid` is set only for
 * plain allow (0) and deny (1) ACEs and is null for every other type.
 */
export type WindowsAce = { type: number; flags: number; mask: number; sid: string | null }

/** `protected` is SE_DACL_PROTECTED. */
export type WindowsDacl = { protected: boolean; aces: WindowsAce[] }

/** The path's DACL as structure, or null for a NULL DACL (which grants everyone everything). */
export declare function getDaclAces(path: string): WindowsDacl | null

/**
 * Installs exactly the DACL in `sddl`. Its `P` flag picks protected or inheriting. A directory
 * propagates to every existing descendant, which is seconds on a large tree.
 */
export declare function setDaclSddl(path: string, sddl: string): void
export declare function setDaclSddlAsync(path: string, sddl: string): Promise<void>

/** Creates a NEW file already carrying the DACL in `sddl`, then writes `data` into it. */
export declare function createFileWithDacl(
  path: string,
  sddl: string,
  data: Uint8Array,
  strict?: boolean
): void

/** Read bounded regular-file bytes and their DACL through one handle, excluding writers/replacement. */
export declare function readFileWithDacl(
  path: string,
  maxBytes: number
): { data: Uint8Array; dacl: WindowsDacl | null } | null
/** Missing returns null; native read failures carry syscall='CredReadW' and numeric win32Code. */
export declare function readGenericCredential(target: string): Uint8Array | null
export declare function writeGenericCredential(target: string, user: string, data: Uint8Array): void
/**
 * Reads and compares the stored blob against `expected` (null requires absence) immediately before
 * `CredWriteW` in one synchronous native call; returns whether it wrote. Win32 Credential Manager
 * has no cross-process atomic CAS, so this narrows the window rather than eliminating it entirely.
 */
export declare function compareAndWriteGenericCredential(
  target: string,
  user: string,
  data: Uint8Array,
  expected: Uint8Array | null
): boolean

/**
 * Adds an allow rule for `sid` to the existing DACL, keeping its protection state; Windows orders
 * the result canonically. A NULL DACL already allows everyone, so it is left untouched.
 */
export declare function grantAccess(
  path: string,
  sid: string,
  accessMask: number,
  options: GrantAccessOptions
): void
export declare function grantAccessAsync(
  path: string,
  sid: string,
  accessMask: number,
  options: GrantAccessOptions
): Promise<void>

export type StdHandleInheritanceFailure = { stream: 'stdin' | 'stdout' | 'stderr'; code: number }

/**
 * Makes the process's std handles non-inheritable, skipping absent ones. Never throws; returns the
 * handles SetHandleInformation rejected (e.g. a legacy console pseudo-handle) with their Win32 code.
 */
export declare function clearStdHandleInheritance(): StdHandleInheritanceFailure[]

/**
 * `exitWatchError` is the Win32 code when the exit can't be observed; the child still runs.
 * `breakawayDenied`: a job this process is in forbids breakaway, so the child stays in it.
 */
export type IsolatedSpawnResult = {
  pid: number
  exitWatchError: number | null
  breakawayDenied: boolean
}

/**
 * Starts `file` detached, hidden and outside this process's jobs where they allow it, inheriting
 * only a NUL handle for its stdio, so none of this process's other inheritable handles reach it. `commandLine` is the full, already quoted line
 * (argv[0] included); an empty `cwd` keeps ours; `environmentBlock` is `K=V\0…\0\0`. `onExit` gets the exit code and never
 * keeps the event loop alive. Throws an Error naming the failed Win32 call.
 */
export declare function spawnDetachedIsolated(
  file: string,
  commandLine: string,
  cwd: string,
  environmentBlock: string,
  onExit: (code: number) => void
): IsolatedSpawnResult

/** `spawnDetachedIsolated` for a GUI app, whose first window shows normally; older binaries lack it. */
export declare function spawnDetachedAppIsolated(
  file: string,
  commandLine: string,
  cwd: string,
  environmentBlock: string,
  onExit: (code: number) => void
): IsolatedSpawnResult

/** `error` names the failed Win32 call when the owning process or its token can't be read. */
export type TcpClientOwner = { pid: number; sid: string } | { pid: number; error: string }

/**
 * Owner of the live IPv4 connection from `client` to `server`, read from the connecting side's
 * row, or null when none is listed. Rejects when the connection table can't be read.
 */
export declare function tcpClientOwnerAsync(
  clientHost: string,
  clientPort: number,
  serverHost: string,
  serverPort: number
): Promise<TcpClientOwner | null>

/**
 * The share behind each drive letter in `letters` (such as `QR`), as this logon maps it; a local path for
 * a disk; '' when this logon has nothing connected there; null when Windows won't name it. Follows
 * `subst`. Never opens a drive.
 */
export declare function driveConnectionsAsync(letters: string): Promise<(string | null)[]>

/** Times are 100 ns ticks; `startTicks` counts from 1601 and is 0 when Windows records none. */
export type WindowsProcessResources = {
  pid: number
  ppid: number
  name: string
  workingSetBytes: number
  pagefileBytes: number
  cpuTicks: bigint
  startTicks: bigint
}

/** Every process except the idle one, from one system snapshot; opens and starts no process. */
export declare function processResourcesAsync(): Promise<WindowsProcessResources[]>

/**
 * Decrypts a current-user DPAPI blob (no entropy, never prompts). Returns null when DPAPI refuses
 * it (wrong user or machine, corruption). Replaces a PowerShell Add-Type path that Constrained
 * Language Mode blocks.
 */
export declare function dpapiUnprotectData(blob: Uint8Array): Uint8Array | null
/** Encrypts under the current user with DPAPI (no entropy); throws on failure. Used to seed tests. */
export declare function dpapiProtectData(data: Uint8Array): Uint8Array

export type VerifiedRegularFileRead = {
  /** Normalized DOS/UNC path bound to the opened handle via GetFinalPathNameByHandleW. */
  finalPath: string
  /** Up to `maxBytes` read directly from that verified handle. */
  data: Uint8Array
}

/**
 * Opens each path with FILE_FLAG_OPEN_REPARSE_POINT off the main thread, rejects non-disk files,
 * directories, and reparse points on the opened handle, resolves its kernel final path via
 * GetFinalPathNameByHandleW, and reads up to `maxBytes` directly from that same handle.
 */
export declare function readVerifiedRegularFilesAsync(
  paths: readonly string[],
  maxBytes: number
): Promise<(VerifiedRegularFileRead | null)[]>

/** Whether the resolved binary exports `name`; loads it, but calls nothing else. */
export declare function hasNativeExport(name: string): boolean

/** True on builds whose isolated spawn requests job breakaway; older binaries lack the export. */
export declare function isolatedSpawnBreaksAwayFromJob(): boolean
