# Orca agent guide

- Never steal focus: run tests and agent-launched apps with `ORCA_BACKGROUND_LAUNCH=1`, drive hidden renderers via CDP, and never show, focus, or activate a window on the user's desktop.
- Run `pnpm check:changed` once before pushing; never pass `--no-verify`. While iterating, run only checks affected by your change. Never run raw `tsc`; use `pnpm tc:node|tc:web|tc:cli`. If a check fails twice, stop and report the failure.
- Prefer proving a change by running it. Add a test only where a silent regression is costly, and delete low-value tests you touch.
- Comments explain why, not how. When no automated check covers a choice, match the closest existing code in the area you are changing.

Architecture map: [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).
