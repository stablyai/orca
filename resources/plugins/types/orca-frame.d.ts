// Author typings for `window.orca` in plugin panels and custom editors (`sandboxed-ui`).
// Mirrors src/shared/plugins/frames/plugin-panel-shell.ts (checked by plugin-frame-typings.test.ts).

declare module 'orca/frame' {
  import type {
    Disposable,
    HostApi,
    HostApiVersion,
    JsonValue,
    PluginBridgeApi,
    PluginEvents,
    SecretsApi,
    SettingsApi,
    StorageApi
  } from 'orca/host'

  export type FrameTheme = { colorScheme: 'light' | 'dark' }
  /** `bytes` documents come from editors whose manifest sets `"contentKind": "bytes"`. */
  export type EditorContent = { kind: 'text'; text: string } | { kind: 'bytes'; bytes: ArrayBuffer }
  export type EditorDocument = {
    /** Rises with each document Orca sends, not with your own edits. */
    readonly version: number
    readonly readOnly: boolean
    readonly content: EditorContent
    /** Bytes documents: the manifest suffix that matched, e.g. `xlsx`. */
    readonly fileType?: string
    /** Only for a session with `merge`: the file changed on disk while the tab had unsaved edits;
     *  this is the disk content those edits started from. */
    readonly ancestor?: EditorContent
  }
  /** The whole new content, made against document `baseVersion`. */
  export type EditorEdit = { baseVersion: number; content: EditorContent }
  /** Payloads of `orca.on(event, handler)`: frame events, and workspace and agent events (each
   *  needs the read capability of its domain: `workspace:read` or `agent:read`). */
  export type FrameEvents = PluginEvents & {
    /** The `--orca-*` variables and the `light`/`dark` class on `<html>` already changed. */
    theme: FrameTheme
    /** Custom editors: a new document; `orca.document.onDidChange` is the usual way to listen. */
    'editor.document': EditorDocument
    /** Custom editors: post pending edits before a save; Orca waits for a returned promise. */
    'editor.flush': undefined
  }
  export type SaveAsOptions = {
    suggestedName?: string
    mimeType?: string
    data: string | ArrayBuffer | ArrayBufferView
  }
  export type EditorDocumentApi = {
    /** The latest document, with your accepted edits' content at the same version. */
    get(): Promise<EditorDocument>
    /** Replays the current document, then each one Orca sends when the file changes outside. */
    onDidChange(handler: (document: EditorDocument) => void): Disposable
    /** Rejects with `conflict`, `too_large` or `not_permitted` (read-only). */
    applyEdit(edit: EditorEdit): Promise<null>
    /** Document sync in one call; resolves once theme, locale and the first document are in. */
    session<T = string>(options?: EditorSessionOptions<T>): Promise<EditorSession<T>>
    /** What `setViewState` last kept for this tab, or null. A tab's editor reopens (tab switch,
     *  plugin reload) with it while Orca runs; it is in once the first document is. Absent on
     *  older Orca: check `'getViewState' in orca.document`. */
    getViewState(): JsonValue
    /** Keeps this tab's view (scroll, zoom; never document content); null forgets it. Throws for
     *  values JSON cannot hold, non-finite numbers included, and for more than 16,384
     *  characters of JSON (string length, not bytes). Call it on every view change, not after a
     *  debounce: a tab switch unloads the frame at once. Orca coalesces bursts and always keeps the
     *  newest view; skip unchanged ones. Absent on older Orca: check `'setViewState' in orca.document`. */
    setViewState(state: JsonValue): void
    /** Names this tab, for an editor that shows something other than its file (a diff viewer, one
     *  sheet of a workbook); null goes back to the file's name. One line of plain text: Orca cuts it
     *  at 120 characters. The tab keeps it while Orca runs, also when it is in the background, and
     *  drops it when Orca shows Source, Changes or a notice here: set it each time the editor starts.
     *  Absent on older Orca: check `'setTitle' in orca.document`. */
    setTitle(title: string | null): void
  }
  /** `decode`/`encode` default to plain text; a bytes editor passes both. */
  export type EditorSessionOptions<T> = {
    decode?: (content: EditorContent) => T
    encode?: (value: T) => EditorContent
    /** On a conflict `base` is the last accepted value; when the file changes on disk under the
     *  tab's unsaved edits, `base` is the disk content those edits started from and Orca skips its
     *  banner. Without it the outside document wins, or Orca shows its banner. */
    merge?: (base: T, outside: T, mine: T) => T
    /** Wait after the last change before sending it; default 250. */
    debounceMs?: number
  }
  export type EditorSession<T> = {
    /** The latest value, including changes Orca has not accepted yet. */
    readonly value: T
    readonly readOnly: boolean
    /** Schedules an edit; one is in flight at a time and later changes coalesce. No-op read-only. */
    change(next: T): void
    /** Sends now; rejects with the refusal's `code`. A refused draft is kept, except on a conflict without merge. */
    flush(): Promise<void>
    /** The file changed outside the editor, or a conflict merged; never your own accepted edits. */
    onReplace(handler: (value: T) => void): Disposable
    dispose(): void
  }
  export type OrcaFrameApi = {
    readonly api: HostApiVersion
    readonly host: HostApi<'panel' | 'editor'>
    on<E extends keyof FrameEvents>(
      event: E,
      handler: (payload: FrameEvents[E]) => unknown
    ): Disposable
    /** Orca's UI language as a BCP-47 tag. */
    readonly locale: string
    /** Your plugin's own worker: `request` its handlers, hear what it `post`s. */
    readonly plugin: PluginBridgeApi
    /** The plugin's own storage, the same its worker uses (`storage:own`). */
    readonly storage: StorageApi
    /** The plugin's settings, declared ones with their defaults (`settings:own`). */
    readonly settings: SettingsApi
    /** The plugin's encrypted secrets (`secrets:own`). */
    readonly secrets: SecretsApi
    /** Desktop isolated frames only; needs a click or key press in the frame. */
    readonly shell?: {
      /** `reason`: the person cancelled, or Orca's window was hidden so nobody could confirm. */
      openExternal(
        url: string
      ): Promise<{ opened: boolean; reason?: 'cancelled' | 'consent-unavailable' }>
    }
    /** Desktop isolated frames only; `cancelled` when the person closes the dialog. */
    readonly files?: {
      saveAs(options: SaveAsOptions): Promise<{ status: 'saved' | 'cancelled' }>
    }
    /** Custom editors only. Orca keeps no undo history for them: Cmd/Ctrl+Z reaches the frame. */
    readonly document?: EditorDocumentApi
  }

  global {
    /** Defined by Orca's frame shell before any plugin script runs; also `window.orca`. */
    var orca: OrcaFrameApi
  }
}
