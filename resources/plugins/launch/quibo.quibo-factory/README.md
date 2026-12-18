# Quibo Factory

Bundled plugin for the factory UI. It contributes the Kanban panel (`src/panel.tsx`, declarative components). The worker reads
tickets through `worker/quibo-core.mjs`, a generated copy of `@quibo/core`'s read-only reader:
run `pnpm generate:quibo-factory-core` after changing it, then update the `contentHash` in
`../bundled-plugins.json`.

After editing any file here, update this plugin's `contentHash` in `../bundled-plugins.json`.
