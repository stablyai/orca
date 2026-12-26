/** Stops mise and aqua shims installing a missing tool; only MISE_OFFLINE stops mise `lazy = true` shims. */
export const BACKGROUND_PROBE_NO_INSTALL_ENV = {
  MISE_OFFLINE: '1',
  MISE_AUTO_INSTALL: '0',
  MISE_EXEC_AUTO_INSTALL: '0',
  MISE_NOT_FOUND_AUTO_INSTALL: '0',
  AQUA_DISABLE_LAZY_INSTALL: 'true'
} as const
