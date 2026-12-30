// Author typings for the `orca` object a `trusted-worker` plugin's `activate(orca)` receives.
// Type-only: `import type { OrcaWorkerApi } from 'orca/worker'`; there is no runtime module.
// Mirrors src/main/plugins/workers/plugin-host-runtime.ts (checked by plugin-worker-typings.test.ts).

declare module 'orca/worker' {
  import type {
    Disposable,
    HostApi,
    HostApiVersion,
    JsonValue,
    PluginEventName,
    PluginEvents,
    PluginHookName,
    PluginHooks,
    PluginPanelEvents,
    PluginRequestInput,
    PluginRequestOutput,
    PluginRequests,
    SecretsApi,
    SettingsApi,
    StorageApi,
    Undeclared
  } from 'orca/host'

  export type {
    Disposable,
    HostCallError,
    HostErrorCode,
    JsonValue,
    PluginEventName,
    PluginEvents,
    PluginHookName,
    PluginHooks
  } from 'orca/host'

  /** `signal` aborts when Orca stops waiting for the command. */
  export type CommandContext = { signal: AbortSignal }
  /** The open panel or editor that asked; `id` stays the same while it stays open. */
  export type PanelCaller = { id: string; surface: 'panel' | 'editor'; contributionId: string }
  /** `signal` aborts when the request times out or its panel closes. */
  export type PanelRequestContext = { panel: PanelCaller; signal: AbortSignal }
  export type PanelsApi = {
    /** Answers a panel's `plugin.request(name, input)` with a JSON value. A thrown error whose
     *  `code` is a host error code (`invalid_params`, `conflict`, ...) reaches the panel with it;
     *  any other is `action_failed`. */
    handle<K extends keyof PluginRequests>(
      name: K,
      handler: (
        input: PluginRequestInput<K>,
        context: PanelRequestContext
      ) => PluginRequestOutput<K> | Promise<PluginRequestOutput<K>>
    ): Disposable
    handle<N extends string>(
      name: Undeclared<N, PluginRequests>,
      handler: (input: JsonValue | undefined, context: PanelRequestContext) => unknown
    ): Disposable
    /** To every open panel of this plugin, or one (`panel` from a request's context). Fire and
     *  forget: at most 256 KiB, 200 per 10 s. */
    post<K extends keyof PluginPanelEvents>(
      event: K,
      payload: PluginPanelEvents[K],
      options?: { panel?: string }
    ): void
    post<N extends string>(
      event: Undeclared<N, PluginPanelEvents>,
      payload?: JsonValue,
      options?: { panel?: string }
    ): void
  }
  /** `workspaceId`: the chat's workspace, as `workspace.list` names it; null when there is none or
   *  the plugin lacks `workspace:read`. */
  export type ChatLinkContext = { workspaceId: string | null; signal: AbortSignal }
  /** A hover card Orca draws for a chat link: plain text only. */
  export type ChatLinkCard = {
    title: string
    subtitle?: string
    text?: string
    /** At most 8 lines listed under the text. */
    items?: string[]
    tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
    /** At most 6; a press reaches `press` with the button's id. */
    buttons?: { id: string; label: string; primary?: boolean }[]
    note?: string
  }
  /** What a click on a chat link does. `panel` opens one of this plugin's panels in the clicked
   *  chat's window and hands it `reveal` through `orca.chatLinks.onReveal`; a reveal counts as an
   *  `orca.panels.post` (same size and rate limits). */
  export type ChatLinkAction =
    | { kind: 'none' }
    | { kind: 'panel'; panel: string; reveal?: JsonValue }
    | { kind: 'url'; url: string }
    | { kind: 'file'; path: string; line?: number }
  export type ChatLinkHandlers = {
    /** Which of the matched texts name something real; only those become links. Without it,
     *  every match is a link. */
    resolve?(texts: string[], context: ChatLinkContext): string[] | Promise<string[]>
    card?(
      text: string,
      context: ChatLinkContext
    ): ChatLinkCard | null | Promise<ChatLinkCard | null>
    open?(
      text: string,
      context: ChatLinkContext
    ): ChatLinkAction | null | Promise<ChatLinkAction | null>
    /** A card button; answer a new card to redraw it, and a `message` to show briefly. */
    press?(
      text: string,
      button: string,
      context: ChatLinkContext
    ):
      | { card?: ChatLinkCard | null; message?: string }
      | null
      | Promise<{ card?: ChatLinkCard | null; message?: string } | null>
  }
  const hookContinue: unique symbol
  /** What `next(event)` returns; return it to let the chain go on. */
  export type HookContinue = { readonly [hookContinue]: true }
  export type HookHandler<H extends PluginHookName> = (
    event: PluginHooks[H]['event'],
    next: (event?: PluginHooks[H]['event']) => HookContinue
  ) =>
    | HookContinue
    | PluginHooks[H]['result']
    | void
    | Promise<HookContinue | PluginHooks[H]['result'] | void>
  export type OrcaWorkerApi = {
    readonly api: HostApiVersion
    readonly commands: {
      /** A string result is shown as-is in Orca; anything else as JSON. */
      register(
        commandId: string,
        handler: (args: unknown, context: CommandContext) => unknown
      ): Disposable
    }
    readonly events: {
      /** Only events listed in the manifest's `contributes.events` arrive. */
      on<E extends PluginEventName>(
        event: E,
        handler: (payload: PluginEvents[E]) => void | Promise<void>
      ): Disposable
    }
    readonly hooks: {
      /** Only hooks listed in `contributes.hooks` run. Return `next(event)` to go on (with the
       *  fields the hook allows changed), a result such as `{ deny: reason }` to stop, or nothing
       *  to pass. Plugins run in turn, then Orca acts; past 2 s, or on a throw, Orca carries on as
       *  if this plugin passed and logs it. */
      on<H extends PluginHookName>(hook: H, handler: HookHandler<H>): Disposable
    }
    readonly host: HostApi<'worker'>
    /** Answers for `contributes.chatLinks`, by link id (Orca 1.4.328). */
    readonly chatLinks: {
      handle(linkId: string, handlers: ChatLinkHandlers): Disposable
    }
    /** This plugin's panels and custom editors. */
    readonly panels: PanelsApi
    /** Same store as panels' `storage` (`storage:own`); `onDidChange` hears their writes too. */
    readonly storage: StorageApi
    /** `settings:own`; `onDidChange` also hears the person changing them in Settings. */
    readonly settings: SettingsApi
    /** `secrets:own`. */
    readonly secrets: SecretsApi
    /** Consented capability kinds; informational, the host re-checks every call. */
    readonly grantedCapabilities: readonly string[]
    /** Lands in `orca plugin logs`. */
    log(message: string): void
  }
  /** A worker's `main` must export it as the DEFAULT export (`export default function
   *  activate(orca)`); Orca calls it once when the worker starts and never calls a named
   *  `activate`. An optional `export function deactivate()` is awaited, for up to 2 seconds,
   *  before it stops. */
  export type Activate = (orca: OrcaWorkerApi) => void | Promise<void>
}
