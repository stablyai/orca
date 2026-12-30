import {
  SHELL_LIFECYCLE_FRAME_PREFIX as PREFIX,
  MAX_SHELL_LIFECYCLE_FRAME_LENGTH as MAX_EVENT_LENGTH,
  filterShellLifecycleGap
} from './managed-shell-lifecycle-framing'
import { readShellLifecycleStateFile } from './managed-shell-lifecycle-state-file'
import type { ShellLifecycleObservation } from '#shared/terminal-shell-lifecycle'
import type { PtyChildProcessVerdict } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'

export { SHELL_LIFECYCLE_BINDING_ENV } from './managed-shell-lifecycle-state-file'
const MAX_SIGNAL_AGE_MS = 30_000

export type ManagedShellLifecycleHandoverState = {
  binding: string
  tail: string
  dropping: boolean
  sequence: number
  afterGap?: boolean
  revokedTail?: boolean
}

export function isManagedShellLifecycleHandoverState(
  value: unknown
): value is ManagedShellLifecycleHandoverState {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'binding' in value &&
    typeof value.binding === 'string' &&
    value.binding.length > 0 &&
    value.binding.length <= MAX_EVENT_LENGTH &&
    'tail' in value &&
    typeof value.tail === 'string' &&
    value.tail.length <= MAX_EVENT_LENGTH &&
    'dropping' in value &&
    typeof value.dropping === 'boolean' &&
    'sequence' in value &&
    typeof value.sequence === 'number' &&
    Number.isSafeInteger(value.sequence) &&
    value.sequence >= 0 &&
    (!('revokedTail' in value) || typeof value.revokedTail === 'boolean') &&
    (!('afterGap' in value) || typeof value.afterGap === 'boolean')
  )
}

/** Live process-host evidence only; never restore this state from terminal history. */
export class ManagedShellLifecycle {
  private tail = ''
  private revokedTail = false
  private dropping = false
  private afterGap = false
  private sequence = 0
  private revision = 0
  private phase: ShellLifecycleObservation['phase'] = 'unknown'
  private reason = 'missing-integration'
  private signalAt: number | null = null

  constructor(
    private readonly binding: string | undefined,
    private readonly statePath?: string,
    handover?: ManagedShellLifecycleHandoverState
  ) {
    if (handover) {
      this.tail = handover.tail
      this.revokedTail = handover.revokedTail === true
      this.dropping = handover.dropping
      this.sequence = handover.sequence
      this.afterGap = handover.afterGap === true
    }
  }

  exportHandoverState(): ManagedShellLifecycleHandoverState | undefined {
    return this.binding
      ? {
          binding: this.binding,
          tail: this.tail,
          ...(this.revokedTail ? { revokedTail: true } : {}),
          dropping: this.dropping,
          sequence: this.sequence,
          ...(this.afterGap ? { afterGap: true } : {})
        }
      : undefined
  }

  get generation(): number {
    return this.revision
  }

  accept(data: string): string {
    if (!this.binding) {
      return data
    }
    // Filter pre-input bytes and consume their sequence without restoring their authority.
    const revoked = this.revokedTail
    let input = this.tail + data
    this.tail = ''
    this.revokedTail = false
    if (this.afterGap) {
      const resumed = filterShellLifecycleGap(input, this.binding)
      if (resumed === null) {
        this.tail = input
        this.revokedTail = revoked
        return ''
      }
      this.afterGap = false
      input = resumed
    }
    let output = ''
    while (input.length > 0) {
      const start = this.dropping ? 0 : input.indexOf(PREFIX)
      if (start < 0) {
        let held = Math.min(input.length, PREFIX.length - 1)
        while (held > 0 && !PREFIX.startsWith(input.slice(-held))) {
          held--
        }
        this.tail = held === 0 ? '' : input.slice(-held)
        this.revokedTail = revoked && held > data.length
        return output + input.slice(0, input.length - held)
      }
      output += input.slice(0, start)
      input = input.slice(start)
      const bel = input.indexOf('\x07')
      const st = input.indexOf('\x1b\\')
      const end = bel === -1 ? st : st === -1 ? bel : Math.min(bel, st)
      const scanFrom = this.dropping ? 0 : PREFIX.length
      // oxlint-disable-next-line no-control-regex -- ESC, CAN and SUB abort terminal OSC frames.
      const abortOffset = input.slice(scanFrom).search(/\x1b(?=[^\\])|[\x18\x1a]/)
      const abortIndex = abortOffset < 0 ? -1 : scanFrom + abortOffset
      if (abortIndex >= 0 && (end < 0 || abortIndex < end)) {
        this.invalidate('invalid-event')
        this.dropping = false
        input = input.slice(abortIndex)
        continue
      }
      if (end < 0) {
        this.invalidate('pending-event')
        if (input.length > MAX_EVENT_LENGTH || this.dropping) {
          this.invalidate('invalid-event')
          this.dropping = true
          this.tail = input.endsWith('\x1b') ? '\x1b' : ''
        } else {
          this.tail = input
          this.revokedTail = revoked && input.length > data.length
        }
        return output
      }
      if (!this.dropping && end <= MAX_EVENT_LENGTH) {
        this.record(input.slice(PREFIX.length, end))
        if (revoked && input.length > data.length) {
          this.invalidate('input')
        }
      } else {
        this.invalidate('invalid-event')
      }
      this.dropping = false
      input = input.slice(end + (end === st ? 2 : 1))
    }
    return output
  }

  invalidateOutputGap(): void {
    this.tail = ''
    this.revokedTail = false
    this.dropping = false
    this.afterGap = true
    this.invalidate('output-gap')
  }

  invalidateInput(): void {
    this.revokedTail = this.tail.length > 0
    this.invalidate('input')
  }

  async observe(
    children: PtyChildProcessVerdict,
    expectedGeneration = this.revision
  ): Promise<ShellLifecycleObservation> {
    const live = this.phase === 'unknown' ? null : await readShellLifecycleStateFile(this.statePath)
    const receiptAge =
      this.signalAt === null ? null : Math.max(0, performance.now() - this.signalAt)
    const age = live === null ? receiptAge : Math.max(receiptAge ?? 0, live.ageMs)
    const reason =
      expectedGeneration !== this.revision
        ? 'generation-changed'
        : this.phase !== 'unknown' &&
            (!live || live.value !== `${this.binding};${this.sequence};${this.phase}\n`)
          ? 'live-state-unverifiable'
          : age !== null && age > MAX_SIGNAL_AGE_MS
            ? 'stale'
            : this.phase === 'prompt' && children !== 'no-children'
              ? children
              : this.reason
    return {
      confidence:
        reason === 'managed-bash-prompt' || reason === 'managed-bash-command'
          ? 'cooperative'
          : 'none',
      phase:
        reason === 'managed-bash-prompt'
          ? 'prompt'
          : reason === 'managed-bash-command'
            ? 'running'
            : 'unknown',
      source: this.signalAt === null ? 'none' : 'managed-bash',
      reason,
      generation: this.revision,
      signalAgeMs: age
    }
  }

  private record(payload: string): void {
    const [binding, rawSequence, phase, extra] = payload.split(';')
    const sequence = Number(rawSequence)
    if (!this.binding || binding !== this.binding) {
      this.invalidate('foreign-integration')
      return
    }
    if (
      extra !== undefined ||
      !Number.isSafeInteger(sequence) ||
      sequence <= 0 ||
      sequence !== this.sequence + 1 ||
      (phase !== 'prompt' && phase !== 'running' && phase !== 'unknown')
    ) {
      if (Number.isSafeInteger(sequence) && sequence > this.sequence) {
        this.sequence = sequence
      }
      this.invalidate('invalid-sequence')
      return
    }
    this.sequence = sequence
    this.revision++
    this.signalAt = performance.now()
    this.phase = phase
    this.reason =
      phase === 'prompt'
        ? 'managed-bash-prompt'
        : phase === 'running'
          ? 'managed-bash-command'
          : 'unsupported-hooks'
  }

  private invalidate(reason: string): void {
    this.revision++
    this.phase = 'unknown'
    this.reason = reason
  }
}
