export type OpenCodeWslRuntime = { distro: string; pending?: true } & (
  | { executable: string; readerPath: string; error?: never }
  | { error: string; executable?: never; readerPath?: never }
)
