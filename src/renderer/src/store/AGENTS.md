# Renderer store

## Choose the smallest subscription

Import the hooks from [`@/store/use-app-store-keys`](./use-app-store-keys.ts). They respect the frozen snapshot of a retained view and resume from current state when it becomes live.

```tsx
const tabId = useAppStoreKey('activeTabId')
const email = useAppStoreKey('orcaProfileAuthStatus', (auth) => auth?.cloud?.email)
const muted = useAppStoreEntry('notificationsMutedByWorktree', worktreeId) ?? false
const hasSelection = useAppStoreFields(['activeRepoId', 'activeWorktreeId'], (s) =>
  Boolean(s.activeRepoId && s.activeWorktreeId)
)
```

- For a row keyed by workspace, tab or pane, prefer `useAppStoreEntry` on a string-keyed record. Missing or deleted entries read as `undefined`. Pass `null` for the ID to pause updates. Preserve host-qualified IDs when a record uses them.
- For multiple fields, pass a nonempty literal tuple. Use `as const` for a shared list. TypeScript checks the selector against those fields. Include every field a helper reads, even optional ones.
- Call hooks unconditionally. To pause a field or a join, use `useAppStoreKeyWhen(enabled, key, selector, fallback)` or `useAppStoreFieldsWhen(enabled, keys, selector, fallback)`.
- Return a primitive or a stable reference. For a new object or array of stable values, wrap the selector in `useShallow` from `@/store/shallow`. Memoize expensive calculations separately.
- Keep selectors pure. A hidden `getState()` read can go stale. Use [`appStoreActions`](./actions.ts) for commands in event handlers. For an imperative observer, subscribe with `subscribeAppStoreKeys` and dispose of the subscription when its owner stops.

## Preserve per-ID updates

Replace changed entries immutably and keep unchanged references. For frequent record writes, use [`replaceRecordEntries` or `recordDraft`](./record-transitions/keyed-record-transitions.ts) to record exactly which IDs changed. An unannotated replacement checks all subscribed IDs. An incomplete list of changed IDs can leave a row stale.

CI limits wildcard subscriptions and selectors that return entire frequently updated maps per file. After removing one, run `pnpm check:whole-hot-map-selector-ratchet --prune` and review the baseline diff. Keep performance contracts in `*.performance.test.*` and count selector calls separately from React renders.

Type a helper's `set` and `get` as `AppStoreSet` and `AppStoreGet` from [`types.ts`](./types.ts), not as a per-slice alias; ast-grep rejects the `StateCreator` spelling.
