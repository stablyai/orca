/** `isGuestProgram`: Orca's Bun program runs there, and `readerPath` is the helper's name in it. */
export type OpenCodeWslRuntime = { distro: string } & (
  | { executable: string; readerPath: string; isGuestProgram?: true; error?: never }
  | { error: string; executable?: never; readerPath?: never; isGuestProgram?: never }
)
