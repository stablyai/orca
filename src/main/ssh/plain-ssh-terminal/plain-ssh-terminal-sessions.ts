/** Offer one ephemeral unmanaged SSH session per blocked-migration host; no workspace persistence, agent/status or connected-host state. End on SSH exit, window close/reload or app quit. */
import { randomUUID } from 'node:crypto'
import type * as pty from 'node-pty'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type {
  PlainSshTerminalEvent,
  PlainSshTerminalOpenResult
} from '#shared/terminal/runtime/plain-ssh-terminal'
import { errorMessage } from '#shared/errors/error-message'
import { isInheritedVsCodeGitAskpassDead } from '../../pty/shell-startup/vscode-git-askpass-env'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
import { spawnPtyExecutable } from '../../providers/local-pty/local-pty-executable-spawn'
import { destroyPtyProcess } from '../../providers/local-pty/local-pty-termination'
import { buildPlainSshTerminalArgs } from './plain-ssh-terminal-args'

export type PlainSshTerminalDeps = {
  getTarget: (targetId: string) => SshTarget | undefined
  isMoveBlocked: (targetId: string) => boolean
  findSsh: () => string | null
  mayConfigClaimAlias: (alias: string) => boolean
  loadPtySpawn: () => Promise<typeof pty.spawn>
  homeDir: () => string
  platform: NodeJS.Platform
}

type PlainSshTerminalSink = (event: PlainSshTerminalEvent) => boolean

type Session = {
  id: string
  owner: number
  proc: pty.IPty
  exited: Promise<void>
  hungUp: boolean
  /** Output sent but not yet rendered by the window, in UTF-16 units. */
  unacked: number
  paused: boolean
}

/** Claim before awaiting so concurrent opens cannot spawn twice. */
type Slot = { owner: number; token: symbol; session: Session | null }

const FORCE_KILL_AFTER_MS = 5_000
const QUIT_FORCE_KILL_AFTER_MS = 1_000
// Backpressure large output until rendered instead of accumulating unbounded IPC.
const PAUSE_ABOVE_UNACKED = 512 * 1024
const RESUME_BELOW_UNACKED = 128 * 1024
const MIN_SIZE = 2
const MAX_SIZE = 1_000

const slots = new Map<string, Slot>()
/** Track hung-up processes until exit so quit can still enforce its deadline. */
const sessions = new Map<string, Session>()
let quitting = false

function sshMissingMessage(platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? 'Orca couldn’t find OpenSSH (ssh.exe) on this computer. Install “OpenSSH Client” in Windows Settings > System > Optional features, then try again.'
    : 'Orca couldn’t find ssh on this computer. Install the OpenSSH client, then try again.'
}

function clampSize(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.floor(value)))
    : fallback
}

function releaseSlot(targetId: string, slot: Slot): void {
  if (slots.get(targetId) === slot) {
    slots.delete(targetId)
  }
  if (slot.session) {
    hangUp(slot.session, FORCE_KILL_AFTER_MS)
  }
}

/** Windows node-pty can record exit before emitting it; catch native calls in that gap before they reach the fatal IPC guard. */
function onLivePty(session: Session, call: (proc: pty.IPty) => void): void {
  try {
    call(session.proc)
  } catch {}
}

function hangUp(session: Session, forceAfterMs: number): void {
  if (!session.hungUp) {
    session.hungUp = true
    if (session.paused) {
      // Resume paused Windows PTYs so socket EOF can produce the exit event.
      session.paused = false
      onLivePty(session, (proc) => proc.resume())
    }
    try {
      session.proc.kill()
    } catch {}
  }
  // Re-arm for already-hung-up sessions so quit's shorter deadline still applies.
  const forceKill = setTimeout(() => {
    if (sessions.has(session.id)) {
      try {
        // Windows rejects signal names; the earlier kill already terminated its console.
        session.proc.kill('SIGKILL')
      } catch {}
    }
  }, forceAfterMs)
  forceKill.unref?.()
  void session.exited.then(() => clearTimeout(forceKill))
}

/** Null while another window has this host open. */
function claimSlot(targetId: string, owner: number): Slot | null {
  const held = slots.get(targetId)
  if (held && held.owner !== owner) {
    return null
  }
  // Same-window opens supersede their own stale per-host claim.
  if (held) {
    releaseSlot(targetId, held)
  }
  const slot: Slot = { owner, token: Symbol(targetId), session: null }
  slots.set(targetId, slot)
  return slot
}

/** Puts a running ssh into its claimed slot and sends its output and exit to `sink`. */
function startSession(
  targetId: string,
  slot: Slot,
  proc: pty.IPty,
  sink: PlainSshTerminalSink
): Session {
  let markExited: () => void = () => {}
  const session: Session = {
    id: randomUUID(),
    owner: slot.owner,
    proc,
    exited: new Promise((resolve) => {
      markExited = resolve
    }),
    hungUp: false,
    unacked: 0,
    paused: false
  }
  sessions.set(session.id, session)
  slot.session = session
  proc.onData((data) => {
    if (session.hungUp) {
      return
    }
    if (!sink({ kind: 'data', sessionId: session.id, data })) {
      releaseSlot(targetId, slot)
      return
    }
    session.unacked += data.length
    if (!session.paused && session.unacked > PAUSE_ABOVE_UNACKED) {
      session.paused = true
      onLivePty(session, (live) => live.pause())
    }
  })
  proc.onExit(({ exitCode, signal }) => {
    sessions.delete(session.id)
    if (slots.get(targetId) === slot) {
      slots.delete(targetId)
    }
    destroyPtyProcess(proc, { alreadyKilled: true })
    markExited()
    sink({
      kind: 'exit',
      sessionId: session.id,
      exitCode,
      ...(signal ? { signal } : {})
    })
  })
  return session
}

export async function openPlainSshTerminal(
  deps: PlainSshTerminalDeps,
  request: { targetId: unknown; cols: unknown; rows: unknown; owner: number },
  sink: PlainSshTerminalSink
): Promise<PlainSshTerminalOpenResult> {
  const targetId = typeof request.targetId === 'string' ? request.targetId : ''
  const target = targetId ? deps.getTarget(targetId) : undefined
  // Internal server-owned SSH hops are not user hosts.
  if (!target || target.owner) {
    return { ok: false, reason: 'unknown-target' }
  }
  if (!deps.isMoveBlocked(target.id)) {
    return { ok: false, reason: 'not-blocked' }
  }
  if (quitting) {
    return { ok: false, reason: 'cancelled' }
  }
  const slot = claimSlot(target.id, request.owner)
  if (!slot) {
    return { ok: false, reason: 'already-open' }
  }
  const stillClaimed = (): boolean => !quitting && slots.get(target.id)?.token === slot.token

  const sshPath = deps.findSsh()
  if (!sshPath) {
    releaseSlot(target.id, slot)
    return { ok: false, reason: 'ssh-missing', message: sshMissingMessage(deps.platform) }
  }
  const args = buildPlainSshTerminalArgs(
    target,
    target.configHost && !deps.mayConfigClaimAlias(target.configHost)
      ? { aliasClaimedByConfig: false }
      : undefined
  )
  let proc: pty.IPty
  try {
    const [ptySpawn, vsCodeGitAskpassDead] = await Promise.all([
      deps.loadPtySpawn(),
      isInheritedVsCodeGitAskpassDead()
    ])
    // Reload, replacement or quit revoked this claim during await; never spawn.
    if (!stillClaimed()) {
      return { ok: false, reason: 'cancelled' }
    }
    proc = spawnPtyExecutable({
      file: sshPath,
      args,
      cols: clampSize(request.cols, 80),
      rows: clampSize(request.rows, 24),
      cwd: deps.homeDir(),
      env: buildInheritedLocalPtyEnvironment(undefined, [], vsCodeGitAskpassDead),
      ptySpawn
    })
  } catch (error) {
    releaseSlot(target.id, slot)
    return {
      ok: false,
      reason: 'spawn-failed',
      message: errorMessage(error)
    }
  }
  const session = startSession(target.id, slot, proc, sink)
  return { ok: true, sessionId: session.id, label: target.label }
}

function ownedSession(sessionId: unknown, owner: number): Session | null {
  const session = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined
  return session && session.owner === owner && !session.hungUp ? session : null
}

export function writePlainSshTerminal(sessionId: unknown, owner: number, data: unknown): void {
  const session = ownedSession(sessionId, owner)
  if (session && typeof data === 'string') {
    onLivePty(session, (proc) => proc.write(data))
  }
}

export function resizePlainSshTerminal(
  sessionId: unknown,
  owner: number,
  cols: unknown,
  rows: unknown
): void {
  const session = ownedSession(sessionId, owner)
  if (session) {
    onLivePty(session, (proc) =>
      proc.resize(clampSize(cols, proc.cols), clampSize(rows, proc.rows))
    )
  }
}

export function ackPlainSshTerminal(sessionId: unknown, owner: number, chars: unknown): void {
  const session = ownedSession(sessionId, owner)
  if (!session || typeof chars !== 'number' || !Number.isFinite(chars) || chars <= 0) {
    return
  }
  session.unacked = Math.max(0, session.unacked - chars)
  if (session.paused && session.unacked < RESUME_BELOW_UNACKED) {
    session.paused = false
    onLivePty(session, (proc) => proc.resume())
  }
}

export function closePlainSshTerminal(sessionId: unknown, owner: number): void {
  const session = ownedSession(sessionId, owner)
  if (!session) {
    return
  }
  for (const [targetId, slot] of slots) {
    if (slot.session === session) {
      releaseSlot(targetId, slot)
      return
    }
  }
  hangUp(session, FORCE_KILL_AFTER_MS)
}

export function closePlainSshTerminalsOwnedBy(owner: number): void {
  for (const [targetId, slot] of slots) {
    if (slot.owner === owner) {
      releaseSlot(targetId, slot)
    }
  }
}

/** SSH targets with a plain terminal open or opening: what quit's closeAllPlainSshTerminals would end. */
export function plainSshTerminalTargetIds(): string[] {
  return [...slots.keys()]
}

/** Whether any plain SSH terminal is open or opening in this process (quit would end it). */
export function hasPlainSshTerminalSessions(): boolean {
  return slots.size > 0 || [...sessions.values()].some((session) => !session.hungUp)
}

/** Kill ephemeral sessions on quit and wait for their exits. */
export async function closeAllPlainSshTerminals(): Promise<void> {
  quitting = true
  slots.clear()
  const pending = [...sessions.values()]
  for (const session of pending) {
    hangUp(session, QUIT_FORCE_KILL_AFTER_MS)
  }
  await Promise.all(pending.map((session) => session.exited))
}
