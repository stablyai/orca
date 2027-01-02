/** Active Focus Assist profile: off (0), priority only (1), alarms only (2); null if unavailable. */
export declare function getFocusAssistState(): 0 | 1 | 2 | null

/** Whether Windows reports a system screen reader active via SPI_GETSCREENREADER. */
export declare function isScreenReaderRunning(): boolean

/** Whether the resolved native .node binding exports `name` directly (not only a JS wrapper). */
export declare function hasNativeExport(name: string): boolean
