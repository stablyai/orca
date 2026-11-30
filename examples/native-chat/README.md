# Inline A2UI review example

One A2UI card inside a conversation: two independent choices, an optional note, and a submit action. All content is synthetic. There is no todo writer, model call or separate application.

`inline-review.html` includes the official A2UI 0.15 React renderer and its dependencies. The local bundle is gzip-compressed into the HTML and expanded in the browser, keeping the file under the 512 KB visual limit without CDN requests. Its A2UI wire messages use version 1.0.

## Build and show

```sh
cd examples/native-chat
npm install
npm run build
```

From the repository root, format the generated artifact with `pnpm exec oxfmt --write examples/native-chat/inline-review.html`.

Copy `inline-review.html` to the current conversation's `ORCA_CHAT_SCRATCH_DIR` with a fresh filename, then include `::orca-visual{file="<filename>.html" title="Review session outcomes"}` in the agent's reply.

The card calls `window.orcaVisual.submitAction('review_todos', fields)`. Updated desktop/web hosts stage those values in a host-owned confirmation; **Send choices** sends a normal message to the originating conversation using the existing journaled send machinery. Active agent runs queue the message. The agent interprets the confirmed values in the ongoing workflow; the HTML has no direct file-write capability.

Older Orca builds and native mobile visuals do not expose the bridge. The card reports that it can display but cannot send choices; it never falls back to a network callback or Antigravity's arbitrary `PROMPT` message.

## Prototype boundaries

The bridge accepts only bounded flat form values. An explicit host confirmation is mandatory. The originating session/host comes from Orca, never from the generated document. Before sending, the host re-reads the visual and refuses a changed revision. Pending submits are blocked; a recorded submit completes that mounted visual; uncertain delivery disables retry. These guards are per mounted revision, not a persistent cross-reload approval ledger.

The prototype was exercised in an isolated macOS Orca development profile with Pi: both the fixed card and an agent-authored proposal batch returned confirmed values into the same conversation, and Pi echoed them exactly. The test instructed Pi to echo values without writing todos or decisions, and the observed response was that echo; the HTML itself has no filesystem writer. This is prototype acceptance evidence, not Linux/Windows, native mobile, remote-host or production-release acceptance.

Renderer fixtures run without a paired runtime. They verify rendering, action staging, cancellation, invalid-input feedback and unavailable-source refusal; they do not independently prove a live Pi send. `before` mounts the same HTML in the existing frame with the action bridge disabled, for comparable before/after captures.

To repeat the live smoke test in a chat rooted at this checkout: tell the agent to copy the existing `examples/native-chat/inline-review.html` into its `ORCA_CHAT_SCRATCH_DIR` with a fresh filename and show it using `::orca-visual`. Permit only that scratch HTML write; forbid substituting a Question tool, ask it to end the reply after showing the card, and then echo only the confirmed fields. The expected fields are `reviewDraft`, `updateThread` and `note`.

Malformed requests return `invalid` rather than leaving the form pending forever. A retired card cannot issue a send after a delayed source read. Any exception after attempting a send is treated conservatively as unconfirmed; the UI does not enable automatic retry. The third-party A2UI TextField in this demo has incomplete accessible naming; the host confirmation itself uses native labelled controls.

Pi does not need a new HTML-rendering extension for this example. Its existing file tools can create the artifact; confirmed values come back as a normal user message. A reusable A2UI-producing tool or skill can follow once the host round-trip is proven.
