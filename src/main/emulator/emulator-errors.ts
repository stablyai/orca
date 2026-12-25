import {
  emulatorCodedMessage,
  matchEmulatorErrorCopy,
  type EmulatorCodedMessage,
  type EmulatorFailureCode
} from '../../shared/emulator/emulator-failure-copy'

// Keep error codes stable: agents and CLI callers depend on them.
export class EmulatorError extends Error {
  code: EmulatorErrorCode
  constructor(code: EmulatorErrorCode, message: string) {
    super(message)
    this.code = code
    this.name = 'EmulatorError'
  }
}

export type EmulatorErrorCode =
  | 'emulator_attach_superseded'
  | 'emulator_no_active'
  | 'tab_pinned'
  | 'tab_not_found'
  | 'terminal_not_in_workspace'
  | 'emulator_device_not_found'
  | 'emulator_device_in_use'
  | 'emulator_helper_failed'
  | 'emulator_input_blocked'
  | 'emulator_url_unhandled'
  | 'emulator_simctl_unavailable'
  | 'emulator_not_macos'
  | 'emulator_disabled'
  | 'emulator_unsupported'
  | 'emulator_backend_unsupported'
  | 'emulator_error'

/** Coded availability text for a caught setup error; non-Errors use the fallback sentence. */
export function emulatorErrorCodedMessage(
  error: unknown,
  fallback: EmulatorFailureCode
): EmulatorCodedMessage {
  if (!(error instanceof Error)) {
    return emulatorCodedMessage(fallback)
  }
  const copy =
    error instanceof EmulatorError ? matchEmulatorErrorCopy(error.code, error.message) : null
  if (!copy) {
    return { message: error.message }
  }
  return {
    message: error.message,
    messageCode: copy.code,
    ...(Object.keys(copy.params).length > 0 ? { messageParams: copy.params } : {})
  }
}
