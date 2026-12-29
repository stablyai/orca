# Persistent Feishu / Lark owner DM routing

Implemented locally on upstream `b9af086e818eca71f5f8de5eb14548339b5d272a` (main fetched on 2026-12-27). This is a persistent routing preference for ordinary paired-owner DMs, separate from the one-time DM-topic projection proposed in #82026 / #82027. It preserves the independent-DM behavior introduced by #68908 by default.

## Try it

To try the source change without replacing an installed app, start this worktree with its own development profile (`pnpm dev --worktree-profile`) and configure a test bot and test connector there; do not seed it from a real profile. No development Electron app was launched during this verification.

On the bot's execution computer, open the desktop bot's connection settings, expand its Feishu / Lark connection, and find **Owner DM conversation / 主人私聊会话** below **Who can ask / 谁可以提问**. The connection must already be paired to the owner.

Choose and save one mode:

- **Independent (default):** continue the existing DM's own chat. Upgrades and unconfigured connections behave as before. Switching back resumes that same independent chat and keeps other chats and their history.
- **Follow my current Home Chat:** resolve this bot owner's current Home Chat on every request, including after Home is replaced.
- **Choose an existing local chat:** select an eligible open chat under this bot by title and short ID. The persisted choice uses the complete stable Orca session ID, never its title.

The owner sets this once per bot connection. Restarting the connector reloads it from the existing encrypted credential store. Rotating the app secret in the same installation and pairing preserves the choice.

The desktop and Feishu / Lark then submit into the same native session. The source, sender and connector reply attribution are recorded with each admitted message. No history is copied, no summary simulates context, and no mirroring of desktop messages is enabled.

## Privacy and lifecycle

Only the host's desktop owner may read or change this preference. Agents, plugins, phones, paired remote clients and shared viewers cannot use the settings RPC. Existing remote-host, mobile and other-platform behavior is unchanged; configuring this new option remotely is not exposed in this version.

Only ordinary messages from the credential store's real paired owner use the choice. Other users, groups, explicit DM topics and other connectors retain their existing routing. The host checks bot ownership, connection region, pairing generation, target location, owner custody, closed state, worker identity and existing external links. Chats owned by someone else, workers, other bots, other hosts, and chats bound to another external conversation cannot be selected. Old chats without owner custody metadata are excluded, except the owner's current Home Chat.

A selected chat busy with an unrelated desktop turn is refused rather than taking over that turn's replies. The message is not silently redirected or used to create a replacement session. Wait for the desktop turn to finish and resend, or choose a different chat. A missing, closed, inaccessible or conflicting target, or a choice changed during admission, also produces an explicit notice in the DM. Admission checks run again inside the native message commit.

The request's own reply and proven related worker reports return through the existing reply outbox. Already accepted requests keep their destination when the owner switches the setting; new requests use the new choice. Desktop turns, historical replies and unrelated worker reports are not automatically posted.

Unpairing or changing the owner revokes the owner routing generation and clears the choice. A revoked owner route cannot send old pending replies, file replies or card actions into a new pairing. This does not invalidate other users' and groups' existing installation-bound replies. Removing/replacing an installation also invalidates its routes. Old external links are not automatically stolen or rebound; a conflicting old link may require choosing another unlinked local chat.

A selected chat cleared, closed or otherwise made unavailable is treated conservatively: its original stable ID is not silently rebound to another chat. Home mode follows the bot's current recorded Home instead.

## Local verification

All app-related commands used `ORCA_BACKGROUND_LAUNCH=1`. No running Orca profile, real binding or real platform messages were used. FakeLarkServer listens on loopback, the seam and SQLite outbox are real, native host admission is simulated by the existing test harness, and all test data is temporary.

The regression in `src/main/external-conversations/local-dm-own-chats.test.ts` exercises:

- Default independent routing and reuse of its original session after switching back.
- Home routing, Home replacement and selected existing session reuse.
- Persisted selection, connector restart, SQLite journal reopen and delayed worker reply recovery.
- Duplicate delivery after switching, original-request replies after switching, and source attribution.
- A setting changed between the native pre-run check and admission commit.
- Rejection of forged/missing IDs, another bot's workspace, teammate custody, closed chats, workers and conflicting external links.
- Member DMs and explicit private topics keeping separate sessions; the pre-existing case also exercises group routing and group worker reports.
- Forged member card actions against an owner route, including answers that omit or replace the external ID on a stored private prompt.
- Pending and later owner replies being blocked after unpairing while a member's existing reply still arrives.
- Private desktop replies remaining off the connector, including refusal during a busy local turn.
- Private desktop questions staying in Orca while connector-raised questions on the same selected session still reach its paired DM.

`lark-credential-store.test.ts` verifies encrypted persistence, secret rotation, owner reassignment and bot reassignment. `bots-lark.test.ts` verifies settings admission rejects agent, plugin, paired-device and shared-viewer callers.

Targeted checks used the repository wrappers: `pnpm tc:node`, `pnpm tc:web`, `pnpm tc:cli`, `pnpm check:code-quality:changed`, scoped oxlint/oxfmt, RPC catalog generation, localization catalog validation and the relevant test files. Node/Web/CLI typechecks, changed-code quality, commit-hook lint/format/AST checks, the RPC catalog and localization catalog checks passed. The final targeted regression run passed 39 tests across 8 files with at most 2 workers. The full suite and push gate are left to CI / a later authorized push.

Not validated: live Feishu/Lark delivery, real AI-provider execution, a full Electron app launch, Windows/Linux runtime execution, or remote/mobile configuration. Tests verify the connector routing and real seam/outbox behavior, not a full provider conversation.

Follow-up persistence acceptance explicitly verifies the first inbound DM after recreating the service and connection in all three modes; see [the acceptance record](PERSISTENCE_ACCEPTANCE.md) for the exact session assertions and test-layer limits.

## Settings screenshots

Synthetic fixture data only, reproducible with `pnpm fixtures:shot bots/lark/BotLarkCard:connected --theme both` and the `ownerDmModes` / `ownerDmChats` fixtures. The fixture viewport is 440 CSS pixels wide; screenshot height follows content and open overlays. The browser runs headless.

![Owner DM settings, dark](https://github.com/user-attachments/assets/d3c0e257-0e7e-4035-b030-c759eed7c958)

![Owner DM settings, light](https://github.com/user-attachments/assets/a04db115-66c6-4c22-acb9-2f368c356b1a)

![Three routing modes](https://github.com/user-attachments/assets/1c0743d3-d5a7-4ca4-afb7-fdea0462f5f1)

![Existing session choices](https://github.com/user-attachments/assets/cb6ffa33-fc9c-496e-850e-3eb2f6775c84)
