# Codex usage command selection — behavior and verification

## Version and requirement

This document describes the change in its containing commit relative to `f44de5c507c2a333c81d3e8c52e8a385095fbfb8`. It addresses [issue #68275](https://github.com/stablyai/orca/issues/68275).

Before this change, chat could use a configured Codex executable while usage searched for a default installation. A missing default installation could hide the Codex usage row. A different default installation could supply a reading from the wrong program.

## Supported behavior and rules

- For a host Codex RPC usage probe, a nonempty Codex Command setting is resolved with the existing structured chat command resolver. Its executable and prefix arguments are passed separately to the existing process worker; no shell evaluation is added.
- An explicit command that cannot be safely parsed or resolved is rejected without launching the default CLI. If the independent HTTP fallback succeeds, its fresh reading remains successful, its source is explicitly `web`, and optional `usageMetadata.commandWarning` records the invalid command. The desktop menu and details use the same localized warning text. The details panel shows the command diagnosis once when it is also the refresh error. English, Simplified Chinese and Traditional Chinese messages are declared through the existing i18n mechanism; other locales use the project’s English fallback. The main process passes the diagnostic fact rather than composing presentation copy. If HTTP also fails, the actionable command error and this attempt’s command diagnostic are retained alongside the existing authentication/rate-limit classification. The service may retain previous numbers with an error status, but never inherits a prior command diagnostic. Login guidance and the current command issue are displayed together. The web-fallback-success note is shown only for a successful current reading, never with cached error data. Ordinary RPC/network errors retain their existing fallback rules.
- Clearing the command setting retains the existing default executable discovery order. Live settings are read for each service request; no restart or settings migration is required.
- Manual refresh, full provider polling, explicit target usage reads, inactive account RPC reads and post-reset usage reads receive the same host command settings. **Reset mutations retain their baseline program selection, arguments, home, proxy and idempotency handling; they do not receive the usage command override.**
- A Windows desktop probing a WSL Codex home still invokes Codex in the guest. Its local executable override is not applied inside that WSL distro. A host already running inside WSL uses its own host settings and the existing guest-native resolver.
- Execution stays on the existing owning host. No desktop executable path is added to remote/mobile wire payloads. No new remote forwarding method is introduced. Warning metadata is additive and optional: older hosts omit it and older clients may ignore it; this patch verifies the current desktop warning surfaces, not mobile display.
- The same existing signed-in account/home rules, read-only usage probe arguments, proxy handling, timeouts, cancellation, credential-store selection and reset authorization apply. This change does not add authentication, alter grants, reset credits automatically, or migrate credentials.
- Codex usage command selection and its fallback warning change. Other providers, provider visibility rules, normal-state layout and refresh frequency are unchanged. The warning occupies space only when that condition occurs, and disappears after a successful configured RPC read.

## User flow and boundaries

An Orca user configures Codex Command in the existing agent settings, then refreshes usage in the existing usage surface. A valid configured program can now supply the displayed usage even when it is outside PATH. Command editing requires the same settings access as before; viewing usage grants no additional account or filesystem privileges.

Quoted paths with spaces and supported prefix arguments follow the chat resolver's existing rules. Shell pipelines, substitutions and environment assignments are not newly supported. A wrapper that changes authentication or writes files retains its own behavior: this patch does not make an arbitrary configured executable read-only.

There is no change to default agent environment inheritance beyond the existing command resolver's lookup semantics. No release version is bumped, and no installed Orca application is modified by local verification.

## Tests and acceptance

The regression journey is [`golden-codex-usage-command.spec.ts`](../../../tests/e2e/golden-journeys/golden-codex-usage-command.spec.ts). It runs the real Settings IPC, usage service, process worker and RPC parser in the existing disposable-home Electron fixture. Its test-scoped fixture allocates resources only during execution and always cleans them in `finally`, including failed tests. A directory link/junction supplies a real executable path containing spaces without copying the runtime. The configured executable receives a script argument and prefix flag. The configured fixture returns 37% and the PATH fixture returns 7%. This makes an executable-selection error observable rather than checking mocked calls.

Assertions: configured read is 37%, clearing selects 7%, invalid command plus failed HTTP reports the command error, and invalid command plus successful HTTP displays 61% with the command warning and explicit web source. A repaired command restores 37% and clears the warning. Authentication is synthetic. Requests to the fixed backend endpoint are redirected to a test-owned loopback server; a refusing proxy is an additional boundary. Screenshots and traces use fixture data only.

The [warning journey](../../../tests/e2e/golden-journeys/golden-codex-warning-state.spec.ts) covers consecutive refreshes, sign-in guidance, recovery and language switching. With an invalid command and HTTP 503, the details panel shows one command warning and the refresh failure. A cached 61% reading retains its timestamp and source. Without a previous reading, no percentage is shown. HTTP 429 retains its rate-limit classification. If the command has been fixed and a different error occurs, the old warning disappears.

Local verification of the original patch on macOS arm64 passed the affected-file checks and all eight warning journeys. The three duplicate-warning tests each detected two copies on the earlier build and one on the corrected build. The command-selection journey also reproduced the original 7% reading and verified the configured 37% reading after the fix. These results use simulated accounts.

On this base the panel and warning component share the decision to show either an inline command error or a separate notice. The existing DeepSeek expired-session check is evaluated once for its label and message. No account or usage rule for other providers changes.

Re-run from a supported development environment:

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm test src/main/rate-limits/providers/codex/codex-app-server-usage.test.ts src/main/native-chat/agent-launch/structured-agent-command-resolution.test.ts --maxWorkers=2
ORCA_BACKGROUND_LAUNCH=1 pnpm run test:e2e tests/e2e/golden-journeys/golden-codex-usage-command.spec.ts tests/e2e/golden-journeys/golden-codex-warning-state.spec.ts --workers=1
ORCA_BACKGROUND_LAUNCH=1 pnpm check:changed --base=f44de5c507c2a333c81d3e8c52e8a385095fbfb8 --maxWorkers=2
```

Native Windows/WSL/Linux and real SSH/mobile hosts have not been executed locally. No real account query, credit-reset mutation, or real agent chat is part of this validation. The fixture tests command selection and rendering, not OpenAI service availability or every account configuration. Full repository CI is separate from the scoped changed-files gate.

## Delivery state

At the time of local verification the change had not been submitted, merged, deployed or released. See Git and the linked pull request for subsequent status. A source revert restores the previous command lookup without a data migration.
