/** Active Focus Assist profile: off (0), priority only (1), alarms only (2); null if unavailable. */
export declare function getFocusAssistState(): 0 | 1 | 2 | null
export declare function hasNativeExport(name: string): boolean

export declare function refreshPinnedIcon(
  shortcut: string,
  icon: string,
  mode?: 'current' | 'previous' | 'reloadPin'
): Promise<boolean>
