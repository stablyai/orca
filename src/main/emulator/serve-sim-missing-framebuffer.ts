import { EmulatorError } from './emulator-errors'

const MISSING_FRAMEBUFFER_RE = /No framebuffer display descriptor found/i

export function isMissingFramebufferError(error: unknown): error is EmulatorError {
  return (
    error instanceof EmulatorError &&
    error.code === 'emulator_error' &&
    MISSING_FRAMEBUFFER_RE.test(error.message)
  )
}
