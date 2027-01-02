/** Registry root handles. Orca reads HKCU and HKLM; the rest are here to keep the enum faithful. */
export declare const HK: {
  readonly CR: 0x80000000
  readonly CU: 0x80000001
  readonly LM: 0x80000002
  readonly U: 0x80000003
  readonly PD: 0x80000004
  readonly CC: 0x80000005
  readonly DD: 0x80000006
}

export type RegistryValue = {
  name: string
  type: number
  value?: string | number | number[] | string[]
}

export declare const REQUIRED_CONTRACT_VERSION: 2
export declare const STALE_ADDON_ERROR_CODE: 'ERR_ORCA_STALE_NATIVE_ADDON'

/**
 * Every value under `path`, keyed by value name. Null only when the key does not exist; throws
 * when it exists but cannot be read (access denied, enumeration failure, malformed string data)
 * or when the loaded native addon predates the fail-closed contract, so policy readers fail
 * closed instead of treating the key as absent.
 */
export declare function getRegistryKey(
  root: number,
  path: string
): Record<string, RegistryValue> | null

/** The sign-in this process belongs to, `S-1-5-5-X-Y`. Null when Windows gives none. */
export declare function readLogonSid(): string | null
