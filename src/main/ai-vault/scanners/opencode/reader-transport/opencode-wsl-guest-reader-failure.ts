/** Carries a broken Bun reader from the process that reads to the one that picks the runtime. */
export type GuestReaderFailure = {
  distro: string
  reason: 'crashed' | 'timed_out'
  code: number | null
}

let listener: ((failure: GuestReaderFailure) => void) | undefined

export function onGuestReaderFailure(next: (failure: GuestReaderFailure) => void): void {
  listener = next
}

export function reportGuestReaderFailure(failure: GuestReaderFailure): void {
  listener?.(failure)
}

export function isGuestReaderFailure(value: unknown): value is GuestReaderFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    'distro' in value &&
    typeof value.distro === 'string' &&
    'reason' in value &&
    (value.reason === 'crashed' || value.reason === 'timed_out') &&
    'code' in value &&
    (value.code === null || Number.isInteger(value.code))
  )
}
