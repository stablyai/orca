# Inline A2UI review example

One A2UI card inside a conversation: two independent choices, an optional note, and a submit action. All content is synthetic. There is no todo writer, model call or separate application.

`inline-review.html` includes the official A2UI 0.15 React renderer and its dependencies. The local bundle is gzip-compressed into the HTML and expanded in the browser, keeping the file under the 512 KB visual limit without CDN requests. Its A2UI wire messages use version 1.0.

## Build and show

```sh
cd examples/native-chat
npm install
npm run build
```

Copy `inline-review.html` to the current conversation's `ORCA_CHAT_SCRATCH_DIR` with a fresh filename, then include `::orca-visual{file="<filename>.html" title="Review session outcomes"}` in the agent's reply.

The card calls `window.orcaVisual.submitAction('review_todos', fields)`. Updated desktop/web hosts stage those values in a host-owned confirmation; **Send choices** sends a normal message to the originating conversation using the existing journaled send machinery. Active agent runs queue the message. The agent interprets the confirmed values in the ongoing workflow; the HTML has no direct file-write capability.

Older Orca builds and native mobile visuals do not expose the bridge. The card reports that it can display but cannot send choices; it never falls back to a network callback or Antigravity's arbitrary `PROMPT` message.

## Prototype boundaries

The bridge accepts only bounded flat form values. An explicit host confirmation is mandatory. The originating session/host comes from Orca, never from the generated document. Before sending, the host re-reads the visual and refuses a changed revision. Pending submits are blocked; a recorded submit completes that mounted visual; uncertain delivery disables retry. These guards are per mounted revision, not a persistent cross-reload approval ledger.

The source patch has not been installed into production Orca. Renderer fixtures run without a paired runtime: they verify rendering, action staging, cancellation and refusal before sending when the source is unavailable. They do not prove a live Pi round-trip. That needs an isolated Orca dev runtime before rollout.

Pi does not need a new HTML-rendering extension for this example. Its existing file tools can create the artifact; confirmed values come back as a normal user message. A reusable A2UI-producing tool or skill can follow once the host round-trip is proven.
