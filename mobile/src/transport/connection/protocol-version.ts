// Keep protocol constants aligned with src/shared/remote-runtime/protocol/protocol-version.ts.
// Bump mobile version for changed RPC meaning, not additive optional fields; raise the desktop floor when requiring a newer server feature.

export const MOBILE_PROTOCOL_VERSION = 3
export const MIN_COMPATIBLE_DESKTOP_VERSION = 2
