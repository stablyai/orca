import { randomBytes } from 'node:crypto'
import {
  PROGRAM_RESUME_REQUEST_ENV,
  PROGRAM_RESUME_TOKEN_ENV,
  type ProgramResumeChange,
  type ProgramResumeCommand
} from '../../../shared/program-resume/command'
import { ownRetainedString } from '../../../shared/text/own-retained-string'
import { createTrailingMarkerPrefixFinder } from '../../../shared/terminal/output/trailing-marker-prefix'
import { isProcessAlive } from '../endpoint/identity/daemon-process-inspection'
import {
  PROGRAM_RESUME_MAX_BODY_LENGTH,
  PROGRAM_RESUME_OSC_PREFIX,
  parseProgramResumeReport
} from './program-resume-report'

const OWNER_CHECK_DELAY_MS = 2_000
const QUIT_CHECK_DELAY_MS = 500
const MAX_OWNERS = 64
const findPrefixCarry = createTrailingMarkerPrefixFinder(PROGRAM_RESUME_OSC_PREFIX)

type OwnerRecord = {
  pid: number
  time: number
  command: ProgramResumeCommand | null
  /** The last command it took back. */
  withdrawn?: ProgramResumeCommand
}

export type SessionProgramResumeHandover = { token: string; owners: OwnerRecord[] }

/** A terminal gets its own token when main asked for one; one inherited from Orca's own terminal never passes on. */
export function stampProgramResumeToken(env: Record<string, string>): void {
  const requested = env[PROGRAM_RESUME_REQUEST_ENV] === '1'
  for (const key of Object.keys(env)) {
    if ([PROGRAM_RESUME_TOKEN_ENV, PROGRAM_RESUME_REQUEST_ENV].includes(key.toUpperCase())) {
      delete env[key]
    }
  }
  // A less-privileged child holding the token could otherwise name what root resumes.
  if (requested && process.geteuid?.() !== 0) {
    env[PROGRAM_RESUME_TOKEN_ENV] = randomBytes(32).toString('base64url')
  }
}

/** Verifies one terminal's OSC 7577 reports and holds its latest one. The token stays in the daemon. */
export class SessionProgramResume {
  private readonly token: string | undefined
  private readonly owners = new Map<number, OwnerRecord>()
  private pending = ''
  private ownerCheck: ReturnType<typeof setTimeout> | null = null
  private published: ProgramResumeCommand | null = null
  private disposed = false

  constructor(
    source: { token?: string; handover?: SessionProgramResumeHandover },
    private readonly onChange: (change: ProgramResumeChange) => void
  ) {
    this.token = source.handover?.token ?? source.token
    for (const owner of source.handover?.owners ?? []) {
      this.owners.set(owner.pid, owner)
    }
    this.published = this.latest()
  }

  get current(): ProgramResumeCommand | null {
    this.dropExitedOwners()
    return this.published
  }

  observe(data: string): void {
    if (this.token === undefined || this.disposed) {
      return
    }
    if (this.pending !== '' || data.includes('\x1b')) {
      this.scan(data)
    }
    // Only output starts a check: a program's exit always brings its shell's prompt.
    const quitting = [...this.owners.values()].some((owner) => owner.withdrawn)
    if ((this.published || quitting) && this.ownerCheck === null) {
      this.ownerCheck = setTimeout(
        () => {
          this.ownerCheck = null
          this.dropExitedOwners()
        },
        quitting ? QUIT_CHECK_DELAY_MS : OWNER_CHECK_DELAY_MS
      )
      this.ownerCheck.unref?.()
    }
  }

  exportHandover(): SessionProgramResumeHandover | undefined {
    return this.token === undefined
      ? undefined
      : { token: this.token, owners: [...this.owners.values()] }
  }

  dispose(): void {
    this.disposed = true
    if (this.ownerCheck !== null) {
      clearTimeout(this.ownerCheck)
      this.ownerCheck = null
    }
  }

  private scan(data: string): void {
    const input = this.pending + data
    this.pending = ''
    let cursor = 0
    for (;;) {
      const start = input.indexOf(PROGRAM_RESUME_OSC_PREFIX, cursor)
      if (start === -1) {
        this.pending = findPrefixCarry(input.slice(cursor))
        return
      }
      const bodyStart = start + PROGRAM_RESUME_OSC_PREFIX.length
      let end = bodyStart
      const limit = Math.min(input.length, bodyStart + PROGRAM_RESUME_MAX_BODY_LENGTH + 1)
      while (end < limit && !isControlCode(input.charCodeAt(end))) {
        end += 1
      }
      const code = input.charCodeAt(end)
      const splitTerminator = code === 0x1b && end + 1 === input.length
      const fits = end - bodyStart <= PROGRAM_RESUME_MAX_BODY_LENGTH
      if (fits && (end === input.length || splitTerminator)) {
        this.pending = ownRetainedString(input.slice(start))
        return
      }
      // Resume at the byte that ended the body: a cut-off report may be followed by a whole one.
      cursor = end
      if (fits && (code === 0x07 || (code === 0x1b && input.charCodeAt(end + 1) === 0x5c))) {
        this.accept(input.slice(bodyStart, end))
      }
    }
  }

  private accept(body: string): void {
    const report =
      this.token === undefined ? null : parseProgramResumeReport(body, this.token, Date.now())
    const previous = report ? this.owners.get(report.pid) : undefined
    if (!report || report.time < (previous?.time ?? 0)) {
      return
    }
    const withdrawn =
      report.kind === 'clear' ? (previous?.command ?? previous?.withdrawn) : undefined
    // Reinserted last, so the most recent reporter is the terminal's current program.
    this.owners.delete(report.pid)
    this.owners.set(report.pid, {
      pid: report.pid,
      time: report.time,
      command: report.kind === 'set' ? report.command : null,
      ...(withdrawn ? { withdrawn } : {})
    })
    if (this.owners.size > MAX_OWNERS) {
      const oldest = this.owners.keys().next().value
      if (oldest !== undefined) {
        this.owners.delete(oldest)
      }
    }
    this.publish()
  }

  private dropExitedOwners(): void {
    let quit: ProgramResumeCommand | undefined
    for (const { pid, withdrawn } of this.owners.values()) {
      if (!isProcessAlive(pid)) {
        this.owners.delete(pid)
        quit = withdrawn ?? quit
      }
    }
    this.publish(quit)
  }

  private latest(): ProgramResumeCommand | null {
    return [...this.owners.values()].findLast((owner) => owner.command !== null)?.command ?? null
  }

  private publish(quit?: ProgramResumeCommand): void {
    const latest = this.latest()
    if (latest !== this.published || quit) {
      this.published = latest
      this.onChange({ command: latest, ...(quit ? { quit } : {}) })
    }
  }
}

function isControlCode(code: number): boolean {
  return code < 0x20 || code === 0x7f
}
